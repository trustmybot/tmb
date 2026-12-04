// The rules only GitHub can enforce on a Feature branch repo's base: no merge by hand, pull
// requests only through tmb, no `--no-verify`, no direct push. Local is at least as strict as
// online, so this check only reports: GitHub refusing or unreachable is a note, a missing guard a
// warning, never a failure, and it never changes GitHub's settings. It reads both branch
// protection and the rulesets, since either can hold the guards.
import { type GhResult, type GithubRepo, githubRepoOf, MARK_CONTEXT, presetOf, repoDirOf, type Settings, workingRepos } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import type { DoctorEnv, Finding } from "./types.ts";

export const GITHUB_GUARD_CHECK = "github guards";

const FEATURE_BRANCH = "feature-branch";

/** What GitHub enforces on a branch, from its protection or its rulesets. */
type Guards = {
  /** A pull request with at least one approval. */
  approvedPullRequest: boolean;
  /** tmb's status check, which feature_review sends. */
  statusCheck: boolean;
  /** A push straight to the branch is refused. */
  directPushBlocked: boolean;
};

const NONE: Guards = { approvedPullRequest: false, statusCheck: false, directPushBlocked: false };

type Read = { guards: Guards } | { unknown: string };

type ProtectionBody = {
  required_status_checks?: { contexts?: string[]; checks?: { context: string }[] } | null;
  required_pull_request_reviews?: { required_approving_review_count?: number } | null;
  restrictions?: unknown;
};

type Rule = { type: string; parameters?: { required_approving_review_count?: number; required_status_checks?: { context: string }[] } };

function parsed<T>(result: GhResult & { ok: true }): T | null {
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    return null;
  }
}

/** The branch's classic protection; GitHub's "Branch not protected" is a branch with no guard. */
function protectionOf(result: GhResult): Read {
  if (!result.ok) return /Branch not protected/i.test(result.why) ? { guards: NONE } : { unknown: `branch protection: ${result.why}` };
  const body = parsed<ProtectionBody>(result);
  if (body === null) return { unknown: "branch protection: GitHub's answer was not JSON" };
  const checks = body.required_status_checks;
  const reviews = body.required_pull_request_reviews ?? null;
  return {
    guards: {
      approvedPullRequest: (reviews?.required_approving_review_count ?? 0) >= 1,
      statusCheck: [...(checks?.contexts ?? []), ...(checks?.checks ?? []).map((check) => check.context)].includes(MARK_CONTEXT),
      directPushBlocked: reviews !== null || (body.restrictions !== undefined && body.restrictions !== null),
    },
  };
}

/** The rules every active ruleset applies to the branch. */
function rulesOf(result: GhResult): Read {
  if (!result.ok) return { unknown: `rulesets: ${result.why}` };
  const rules = parsed<Rule[]>(result);
  if (!Array.isArray(rules)) return { unknown: "rulesets: GitHub's answer was not a list of rules" };
  const pullRequests = rules.filter((rule) => rule.type === "pull_request");
  return {
    guards: {
      approvedPullRequest: pullRequests.some((rule) => (rule.parameters?.required_approving_review_count ?? 0) >= 1),
      statusCheck: rules.some((rule) => rule.type === "required_status_checks" && (rule.parameters?.required_status_checks ?? []).some((check) => check.context === MARK_CONTEXT)),
      directPushBlocked: pullRequests.length > 0 || rules.some((rule) => rule.type === "update"),
    },
  };
}

/** The guards one repo's base has, as GitHub says, or why it could not say. */
function guardsOf(read: NonNullable<DoctorEnv["githubApi"]>, dir: string, repo: GithubRepo, base: string): Read {
  const branch = encodeURIComponent(base);
  const answers = [protectionOf(read(dir, repo, `repos/${repo.owner}/${repo.name}/branches/${branch}/protection`)), rulesOf(read(dir, repo, `repos/${repo.owner}/${repo.name}/rules/branches/${branch}`))];
  const known = answers.flatMap((answer) => ("guards" in answer ? [answer.guards] : []));
  if (known.length === 0) return { unknown: answers.map((answer) => ("unknown" in answer ? answer.unknown : "")).join("; ") };
  return {
    guards: {
      approvedPullRequest: known.some((guards) => guards.approvedPullRequest),
      statusCheck: known.some((guards) => guards.statusCheck),
      directPushBlocked: known.some((guards) => guards.directPushBlocked),
    },
  };
}

const SETTINGS_PAGE = (repo: GithubRepo, base: string) => `on GitHub, in ${repo.owner}/${repo.name}'s Settings > Branches (or Rules > Rulesets) for ${base}`;

/** One warning per guard the base lacks, each naming the setting to turn on; none when it has them all. */
function guardFindings(label: string, repo: GithubRepo, base: string, guards: Guards): Finding[] {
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
  return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: ${base} on ${repo.owner}/${repo.name} requires a pull request through tmb and ${MARK_CONTEXT}, and takes no direct push` })];
}

const couldNot = (label: string, why: string) => finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: could not check GitHub's guards: ${why}; the check only reports and blocks nothing` });

/** The GitHub guards of each Feature branch repo's base; only reads GitHub. */
export function githubGuardCheck(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  const repos = settings.repos === null ? [{ name: null, label: "the project", dir: projectDir, base: settings.base_branch }] : workingRepos(settings.repos).map((name) => ({ name, label: name, dir: repoDirOf(projectDir, name), base: settings.repos![name]!.base_branch ?? null }));
  const featureRepos = repos.filter((repo) => presetOf(settings, repo.name)?.id === FEATURE_BRANCH);
  if (featureRepos.length === 0) return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: "no repo follows Feature branch: GitHub's guards on its base are not checked" })];
  return featureRepos.flatMap(({ label, dir, base }) => {
    const repo = githubRepoOf(dir);
    if (repo === null) return [finding(GITHUB_GUARD_CHECK, { status: "ok", summary: `${label}: origin names no GitHub repository, so there are no GitHub guards to check` })];
    if (base === null) return [couldNot(label, "no base branch is set")];
    if (env.githubApi === undefined) return [couldNot(label, "this doctor has no GitHub client")];
    const gh = env.gh();
    if (!gh.installed) return [couldNot(label, "GitHub's CLI, gh, is not installed")];
    if (repo.host === "github.com" && !gh.signedIn) return [couldNot(label, "gh is not signed in to github.com (`gh auth login`)")];
    const read = guardsOf(env.githubApi, dir, repo, base);
    return "unknown" in read ? [couldNot(label, read.unknown)] : guardFindings(label, repo, base, read.guards);
  });
}
