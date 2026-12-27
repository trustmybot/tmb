import type { GhResult, GithubRepo } from "./github.ts";

export type GithubGuardReader = (dir: string, repo: GithubRepo, endpoint: string) => GhResult;

/** What GitHub enforces on a branch, from its protection or its rulesets. */
export type GithubGuards = {
  /** A pull request with at least one approval. */
  approvedPullRequest: boolean;
  /** tmb's status check, which feature_review sends. */
  statusCheck: boolean;
  /** A push straight to the branch is refused. */
  directPushBlocked: boolean;
};

const NONE: GithubGuards = { approvedPullRequest: false, statusCheck: false, directPushBlocked: false };

export type GuardRead = { guards: GithubGuards; unknownStatus?: string } | { unknown: string };

type ProtectionBody = {
  required_status_checks?: { contexts?: string[]; checks?: { context: string }[] } | null;
  required_pull_request_reviews?: { required_approving_review_count?: number } | null;
  restrictions?: unknown;
};

type Rule = { type: string; parameters?: { required_approving_review_count?: number; required_status_checks?: { context: string; integration_id?: number | null }[] } };

function parsed<T>(result: GhResult & { ok: true }): T | null {
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    return null;
  }
}

/** The branch's classic protection; GitHub's "Branch not protected" is a branch with no guard. */
function protectionOf(result: GhResult, context: string): GuardRead {
  if (!result.ok) return /Branch not protected/i.test(result.why) ? { guards: NONE } : { unknown: `branch protection: ${result.why}` };
  const body = parsed<ProtectionBody>(result);
  if (body === null || typeof body !== "object" || Array.isArray(body)) return { unknown: "branch protection: GitHub's answer was not JSON" };
  const checks = body.required_status_checks;
  const reviews = body.required_pull_request_reviews ?? null;
  if (checks != null && (typeof checks !== "object" || Array.isArray(checks)
    || (checks.contexts !== undefined && (!Array.isArray(checks.contexts) || !checks.contexts.every((name) => typeof name === "string")))
    || (checks.checks !== undefined && !contextList(checks.checks)))) return { unknown: "branch protection: malformed required status checks" };
  return {
    guards: {
      approvedPullRequest: (reviews?.required_approving_review_count ?? 0) >= 1,
      statusCheck: [...(checks?.contexts ?? []), ...(checks?.checks ?? []).map((check) => check.context)].includes(context),
      directPushBlocked: reviews !== null || (body.restrictions !== undefined && body.restrictions !== null),
    },
  };
}

function contextList(value: unknown): value is { context: string }[] {
  return Array.isArray(value) && value.every((check) => check !== null && typeof check === "object" && typeof check.context === "string");
}

/** The rules every active ruleset applies to the branch `base`, or why they cannot be read. */
export function readRules(read: GithubGuardReader, dir: string, repo: GithubRepo, base: string): { rules: Rule[] } | { unknown: string } {
  // GitHub gives 30 rules a page unless asked for its most, 100.
  const result = read(dir, repo, `repos/${repo.owner}/${repo.name}/rules/branches/${encodeURIComponent(base)}?per_page=100`);
  if (!result.ok) return { unknown: `rulesets: ${result.why}` };
  const rules = parsed<Rule[]>(result);
  if (!Array.isArray(rules)) return { unknown: "rulesets: GitHub's answer was not a list of rules" };
  if (rules.some((rule) => rule === null || typeof rule !== "object" || typeof rule.type !== "string")) return { unknown: "rulesets: malformed rules" };
  return { rules };
}

/** Whether a branch has a merge queue, or why GitHub could not say. */
export type MergeQueueRead = { queue: boolean } | { unknown: string };

/** Whether a ruleset puts a merge queue on the branch `base`. GitHub's REST answers name no queue of a classic branch protection. */
export function mergeQueueOf(read: GithubGuardReader, dir: string, repo: GithubRepo, base: string): MergeQueueRead {
  const answer = readRules(read, dir, repo, base);
  return "unknown" in answer ? answer : { queue: answer.rules.some((rule) => rule.type === "merge_queue") };
}

/** The guards every active ruleset puts on the branch `base`. */
function rulesetGuardsOf(read: GithubGuardReader, dir: string, repo: GithubRepo, base: string, context: string): GuardRead {
  const answer = readRules(read, dir, repo, base);
  if ("unknown" in answer) return answer;
  const { rules } = answer;
  if (rules.some((rule) => rule.type === "required_status_checks" && !contextList(rule.parameters?.required_status_checks))) return { unknown: "rulesets: malformed required status checks" };
  const pullRequests = rules.filter((rule) => rule.type === "pull_request");
  return {
    guards: {
      approvedPullRequest: pullRequests.some((rule) => (rule.parameters?.required_approving_review_count ?? 0) >= 1),
      statusCheck: rules.some((rule) => rule.type === "required_status_checks" && (rule.parameters?.required_status_checks ?? []).some((check) => check.context === context)),
      directPushBlocked: pullRequests.length > 0 || rules.some((rule) => rule.type === "update"),
    },
  };
}

/** The guards one repo's base has, as GitHub says, or why it could not say. */
export function githubGuardsOf(read: GithubGuardReader, dir: string, repo: GithubRepo, base: string, context: string): GuardRead {
  const branch = encodeURIComponent(base);
  const safely = (readAnswer: () => GuardRead): GuardRead => {
    try { return readAnswer(); } catch { return { unknown: "GitHub returned malformed protection data" }; }
  };
  const answers = [safely(() => protectionOf(read(dir, repo, `repos/${repo.owner}/${repo.name}/branches/${branch}/protection`), context)), safely(() => rulesetGuardsOf(read, dir, repo, base, context))];
  const known = answers.flatMap((answer) => ("guards" in answer ? [answer.guards] : []));
  if (known.length === 0) return { unknown: answers.map((answer) => ("unknown" in answer ? answer.unknown : "")).join("; ") };
  return {
    ...(!known.some((guards) => guards.statusCheck) && answers.some((answer) => "unknown" in answer) ? { unknownStatus: answers.flatMap((answer) => "unknown" in answer ? [answer.unknown] : []).join("; ") } : {}),
    guards: {
      approvedPullRequest: known.some((guards) => guards.approvedPullRequest),
      statusCheck: known.some((guards) => guards.statusCheck),
      directPushBlocked: known.some((guards) => guards.directPushBlocked),
    },
  };
}
