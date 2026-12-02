// The workflow scan's judgement: a pure function from the facts a scan of a repo found to the
// workflow preset they point to, row by row in the order of the scan table in
// docs/flows/2_ONBOARD.md ("The planner recommends the workflow"), and the built preset that stands in for it.
// The same evidence always gives the same answer; reading the repo is workflow-evidence.ts.
import type { ReviewMode } from "./setting-types.ts";

/** A preset's id: one row of the presets table in docs/flows/3_WORKFLOW.md ("Workflows"). */
export type WorkflowPresetId =
  | "one-per-topic"
  | "one-per-task"
  | "github-flow"
  | "trunk-based"
  | "gitflow"
  | "gitlab-flow"
  | "release-branches"
  | "forking"
  | "stacked";

/** The two presets tmb builds today, each stored as a review mode. */
export type BuiltPresetId = "one-per-topic" | "one-per-task";

export type WorkflowPreset = { id: WorkflowPresetId; name: string; meaning: string; built: boolean };

/** The presets, in the order of the table in 3_WORKFLOW.md, each with its one-line meaning. */
export const WORKFLOW_PRESETS: Readonly<Record<WorkflowPresetId, WorkflowPreset>> = {
  "one-per-topic": { id: "one-per-topic", name: "One per topic", meaning: "A long-lived feature branch per topic, one pull request when the topic is done.", built: true },
  "one-per-task": { id: "one-per-task", name: "One per task", meaning: "A branch per task, its pull request opened when the task's review passes.", built: true },
  "github-flow": { id: "github-flow", name: "GitHub Flow", meaning: "One base branch, main, always deployable; a branch per issue, its pull request opened early as a draft.", built: false },
  "trunk-based": { id: "trunk-based", name: "Trunk-based development", meaning: "Small changes on branches that live a day or two, or straight to the trunk.", built: false },
  gitflow: { id: "gitflow", name: "GitFlow", meaning: "Two base branches, develop and main, with release/* and hotfix/* branches merged into both.", built: false },
  "gitlab-flow": { id: "gitlab-flow", name: "GitLab Flow", meaning: "main, promoted by merging it into each environment branch in turn.", built: false },
  "release-branches": { id: "release-branches", name: "Release branches", meaning: "release/x.y cut from main and kept for fixes cherry-picked from main.", built: false },
  forking: { id: "forking", name: "Forking", meaning: "Work in a fork, each issue's pull request going into the upstream repo.", built: false },
  stacked: { id: "stacked", name: "Stacked pull requests", meaning: "Each branch cut from the one below, merged from the bottom up.", built: false },
};

/** The built preset that stands in for each preset not built yet (2_ONBOARD.md, "Two presets are built today"). */
const NEAREST_BUILT: Readonly<Record<WorkflowPresetId, BuiltPresetId>> = {
  "one-per-topic": "one-per-topic",
  "one-per-task": "one-per-task",
  "github-flow": "one-per-topic",
  gitflow: "one-per-topic",
  "gitlab-flow": "one-per-topic",
  "release-branches": "one-per-topic",
  forking: "one-per-topic",
  "trunk-based": "one-per-task",
  stacked: "one-per-task",
};

/** The review mode each built preset stores. */
const REVIEW_MODE_OF: Readonly<Record<BuiltPresetId, ReviewMode>> = { "one-per-topic": "agile", "one-per-task": "truest" };

/** The built preset a preset maps to, and the review mode that one stores. */
export function builtPresetOf(preset: WorkflowPresetId): { builtPreset: BuiltPresetId; reviewMode: ReviewMode } {
  const builtPreset = NEAREST_BUILT[preset];
  return { builtPreset, reviewMode: REVIEW_MODE_OF[builtPreset] };
}

/** One merged pull request, as GitHub reports it. Times are ISO 8601. */
export type MergedPullRequest = {
  number: number;
  baseBranch: string;
  headBranch: string;
  createdAt: string;
  mergedAt: string;
  /** Lines added and deleted. */
  additions: number;
  deletions: number;
  /** How many issues it closes. */
  closesIssues: number;
};

/** An environment branch found in the repo, and how the base branch reaches it. */
export type EnvironmentBranch = {
  branch: string;
  /** Merge commits on the branch whose merged-in side is a commit of the base branch. */
  mergesFromBase: number;
  /** The branch's tip is a commit of the base branch: the base was fast-forwarded into it. */
  atBaseCommit: boolean;
};

/** A source the scan could not read, and why. */
export type UnreadSource = { source: "git" | "github"; why: string };

/** Every fact a scan of a repo found. */
export type WorkflowEvidence = {
  /** False for a repo with no commit, no branch and no remote, or a folder that is no git repo. */
  hasHistory: boolean;
  /** The branch pull requests merge into: origin's default branch, else main or master, else the current one. */
  baseBranch: string | null;
  localBranches: string[];
  /** Remote branches as remote/branch, without each remote's HEAD. */
  remoteBranches: string[];
  remotes: string[];
  tags: string[];
  /** All tags, of which `tags` lists at most the first ones. */
  tagCount: number;
  environmentBranches: EnvironmentBranch[];
  /** Null when GitHub was not read; `unread` then says why. */
  github: { repo: string; isFork: boolean; mergedPullRequests: MergedPullRequest[] } | null;
  unread: UnreadSource[];
};

/** A row of the scan table that matched, with the facts it cites. */
export type MatchedRow = { row: number; finding: string; preset: WorkflowPresetId; facts: string[] };

export type WorkflowRecommendation = {
  preset: WorkflowPreset;
  builtPreset: WorkflowPreset;
  reviewMode: ReviewMode;
  /** Every row that matched, in table order; the first one names the preset. */
  matched: MatchedRow[];
  /** Why the preset was chosen with no row matching; null when a row matched. */
  fallback: string | null;
};

/** Branch names that hold an environment, downstream of main, in GitLab Flow. */
export const ENVIRONMENT_BRANCH_NAMES: readonly string[] = ["staging", "pre-production", "preproduction", "preprod", "production", "prod"];
/** The base branch names a second base sits beside. */
const MAIN_NAMES: readonly string[] = ["main", "master"];
/** The second base, where work lands before release, in GitFlow. */
const DEVELOP_NAMES: readonly string[] = ["develop", "dev"];
/** A release branch named for its version, as release/2.3, release/v2.3 or release/2.3.x. */
const VERSIONED_RELEASE = /^release\/v?\d+\.\d+(?:\.(?:\d+|x))?$/;

/** Fewer merged pull requests than this say nothing about how the repo merges. */
export const MIN_PULL_REQUESTS = 3;
/** A pull request this many lines or fewer, added plus deleted, is small (trunk-based: small changes). */
export const SMALL_PULL_REQUEST_LINES = 200;
/** "Merged within a day or two": two days from opening to merge. */
export const QUICK_MERGE_HOURS = 48;
/** A branch open this long or longer is long-lived, as a topic branch is, against a day or two for trunk-based. */
export const LONG_LIVED_DAYS = 14;
/** A pull request closing this many issues or more holds many issues' work. */
export const MANY_ISSUES = 2;
/** The share of merged pull requests that must show a pattern before the scan calls it the repo's way. */
export const PATTERN_SHARE = 0.8;
/** The long-lived pattern needs only half: a few topic branches stand beside many small fixes. */
export const LONG_LIVED_SHARE = 0.5;
/** At most this many names are cited for one fact. */
const CITED_NAMES = 5;

const HOUR_MS = 3_600_000;

function hoursOpen(pull: MergedPullRequest): number {
  return (Date.parse(pull.mergedAt) - Date.parse(pull.createdAt)) / HOUR_MS;
}

function cite(names: readonly string[]): string {
  const shown = names.slice(0, CITED_NAMES).map((name) => `\`${name}\``).join(", ");
  return names.length > CITED_NAMES ? `${shown} and ${names.length - CITED_NAMES} more` : shown;
}

/** Branch names without their remote, local and remote together, sorted and once each. */
export function branchNames(evidence: Pick<WorkflowEvidence, "localBranches" | "remoteBranches" | "remotes">): string[] {
  const names = new Set(evidence.localBranches);
  for (const remoteBranch of evidence.remoteBranches) {
    const remote = evidence.remotes.filter((name) => remoteBranch.startsWith(`${name}/`)).sort((a, b) => b.length - a.length)[0];
    names.add(remote === undefined ? remoteBranch : remoteBranch.slice(remote.length + 1));
  }
  return [...names].sort();
}

/** The merged pull requests into the base branch, or every one read when the base is unknown. */
function pullsIntoBase(evidence: WorkflowEvidence): MergedPullRequest[] {
  const pulls = evidence.github?.mergedPullRequests ?? [];
  return evidence.baseBranch === null ? pulls : pulls.filter((pull) => pull.baseBranch === evidence.baseBranch);
}

/** The facts for a pattern over the pull requests into the base, or null when too few show it. */
function sharePattern(evidence: WorkflowEvidence, share: number, shows: (pull: MergedPullRequest) => boolean, says: (count: number, of: number, base: string) => string): string[] | null {
  const pulls = pullsIntoBase(evidence);
  if (pulls.length < MIN_PULL_REQUESTS) return null;
  const showing = pulls.filter(shows);
  if (showing.length / pulls.length < share) return null;
  return [says(showing.length, pulls.length, evidence.baseBranch ?? "the base branch"), `for example ${showing.slice(0, CITED_NAMES).map((pull) => `#${pull.number}`).join(", ")}`];
}

type Row = { finding: string; preset: WorkflowPresetId; facts(evidence: WorkflowEvidence, names: string[]): string[] | null };

/** The scan table of 2_ONBOARD.md, in its order. */
const ROWS: readonly Row[] = [
  {
    finding: "A repo with no commit, branch or remote",
    preset: "github-flow",
    facts: (evidence) => (evidence.hasHistory ? null : ["no commit, branch or remote: there is no history to read, so the recommendation comes from the project alone"]),
  },
  {
    finding: "`develop` or `dev` beside `main`",
    preset: "gitflow",
    facts: (_evidence, names) => {
      const develop = names.filter((name) => DEVELOP_NAMES.includes(name));
      const main = names.filter((name) => MAIN_NAMES.includes(name));
      return develop.length > 0 && main.length > 0 ? [`two base branches: ${cite(develop)} and ${cite(main)} both exist`] : null;
    },
  },
  {
    finding: "`release/*` and `hotfix/*` branches",
    preset: "gitflow",
    facts: (_evidence, names) => {
      const release = names.filter((name) => name.startsWith("release/"));
      const hotfix = names.filter((name) => name.startsWith("hotfix/"));
      return release.length > 0 && hotfix.length > 0 ? [`release branches: ${cite(release)}`, `hotfix branches: ${cite(hotfix)}`] : null;
    },
  },
  {
    finding: "`release/x.y` branches and no `develop`",
    preset: "release-branches",
    facts: (_evidence, names) => {
      const versioned = names.filter((name) => VERSIONED_RELEASE.test(name));
      if (versioned.length === 0 || names.some((name) => DEVELOP_NAMES.includes(name))) return null;
      return [`versioned release branches: ${cite(versioned)}`, "no `develop` or `dev` branch"];
    },
  },
  {
    finding: "Environment branches, such as `pre-production` or `production`, that `main` is merged into",
    preset: "gitlab-flow",
    facts: (evidence) => {
      const promoted = evidence.environmentBranches.filter((env) => env.mergesFromBase > 0 || env.atBaseCommit);
      const base = evidence.baseBranch ?? "the base branch";
      return promoted.length === 0
        ? null
        : promoted.map((env) => (env.mergesFromBase > 0 ? `\`${env.branch}\` holds ${env.mergesFromBase} merge(s) of \`${base}\`` : `\`${env.branch}\` is at a commit of \`${base}\``));
    },
  },
  {
    finding: "An `upstream` remote, or a GitHub repo that is a fork",
    preset: "forking",
    facts: (evidence) => {
      const facts: string[] = [];
      if (evidence.remotes.includes("upstream")) facts.push("an `upstream` remote");
      if (evidence.github?.isFork === true) facts.push(`${evidence.github.repo} is a fork on GitHub`);
      return facts.length === 0 ? null : facts;
    },
  },
  {
    finding: "Merged pull requests whose base was another pull request's branch",
    preset: "stacked",
    facts: (evidence) => {
      const pulls = evidence.github?.mergedPullRequests ?? [];
      const byHead = new Map(pulls.map((pull) => [pull.headBranch, pull]));
      const stacked = pulls.filter((pull) => pull.baseBranch !== evidence.baseBranch && byHead.has(pull.baseBranch) && byHead.get(pull.baseBranch) !== pull);
      return stacked.length === 0 ? null : stacked.slice(0, CITED_NAMES).map((pull) => `#${pull.number} merged into \`${pull.baseBranch}\`, the branch of #${byHead.get(pull.baseBranch)!.number}`);
    },
  },
  {
    finding: "Small pull requests, merged into `main` within a day or two",
    preset: "trunk-based",
    facts: (evidence) =>
      sharePattern(
        evidence,
        PATTERN_SHARE,
        (pull) => pull.additions + pull.deletions <= SMALL_PULL_REQUEST_LINES && hoursOpen(pull) <= QUICK_MERGE_HOURS,
        (count, of, base) => `${count} of the last ${of} merged pull requests into \`${base}\` changed at most ${SMALL_PULL_REQUEST_LINES} lines and merged within ${QUICK_MERGE_HOURS} hours`,
      ),
  },
  {
    finding: "One pull request per issue, each closing its issue",
    preset: "github-flow",
    facts: (evidence) =>
      sharePattern(
        evidence,
        PATTERN_SHARE,
        (pull) => pull.closesIssues === 1,
        (count, of, base) => `${count} of the last ${of} merged pull requests into \`${base}\` each closed one issue`,
      ),
  },
  {
    finding: "Long-lived branches, each holding many issues' work",
    preset: "one-per-topic",
    facts: (evidence) =>
      sharePattern(
        evidence,
        LONG_LIVED_SHARE,
        (pull) => pull.closesIssues >= MANY_ISSUES && hoursOpen(pull) >= LONG_LIVED_DAYS * 24,
        (count, of, base) => `${count} of the last ${of} merged pull requests into \`${base}\` were open ${LONG_LIVED_DAYS} days or more and closed ${MANY_ISSUES} issues or more`,
      ),
  },
];

/** When no row matches: the recommendation from the project alone, as for a repo with no history. */
const FALLBACK_PRESET: WorkflowPresetId = "github-flow";

/** The preset the evidence points to: the first matching row of the scan table, with every row that matched and its facts. */
export function recommendWorkflow(evidence: WorkflowEvidence): WorkflowRecommendation {
  const names = branchNames(evidence);
  const matched: MatchedRow[] = [];
  ROWS.forEach((row, index) => {
    const facts = row.facts(evidence, names);
    if (facts !== null) matched.push({ row: index + 1, finding: row.finding, preset: row.preset, facts });
  });
  const presetId = matched[0]?.preset ?? FALLBACK_PRESET;
  const { builtPreset, reviewMode } = builtPresetOf(presetId);
  return {
    preset: WORKFLOW_PRESETS[presetId],
    builtPreset: WORKFLOW_PRESETS[builtPreset],
    reviewMode,
    matched,
    fallback: matched.length === 0 ? `no row of the scan table matched the facts read, so ${WORKFLOW_PRESETS[FALLBACK_PRESET].name} is recommended from the project alone` : null,
  };
}
