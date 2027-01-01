// The release rules release.yml enforces (trustmybot/tmb#469; docs/contributing/RELEASE.md, section 8).
//   bun scripts/release-rules.ts check-stable <tag> <sha>
//       a stable tag vX.Y.Z passes only when an rc tag vX.Y.Z-rc.N points at <sha>, its
//       prerelease exists in trustmybot/tmb-releases, and its release workflow and all other tag
//       workflows in trustmybot/tmb concluded success ("passed rc"). An rc tag always passes.
//   bun scripts/release-rules.ts notes <tag>
//       prints GitHub's generated release notes for trustmybot/tmb since the newest earlier tag
//       of the same kind (stable or rc), or the one-line note when the API fails
//   bun scripts/release-rules.ts move-main <sha>
//       fast-forwards origin's main to <sha>, and fails when main is not an ancestor of it
//   The actions/runs read uses the token in RUNS_TOKEN_VAR (the workflow's own token, which
//   release.yml grants actions: read) when it is set, else the ambient GH_TOKEN.
// Every git and gh call goes through a runner, so the tests stub both.
import { spawnSync } from "node:child_process";

export const SOURCE_REPO = "trustmybot/tmb";
export const RELEASES_REPO = "trustmybot/tmb-releases";
const RELEASE_WORKFLOW_PATH = ".github/workflows/release.yml";
/** The variable release.yml sets to the workflow's own token (github.token) for the actions/runs read. */
export const RUNS_TOKEN_VAR = "TMB_RUNS_TOKEN";

export type RunResult = { status: number; stdout: string; stderr: string };
/** Runs a program (git or gh) with its arguments; `env` overrides variables of the ambient environment for that call. */
export type Runner = (program: string, args: readonly string[], env?: Readonly<Record<string, string>>) => RunResult;

export const spawnRunner: Runner = (program, args, env) => {
  const result = spawnSync(program, [...args], { encoding: "utf8", timeout: 60_000, env: env ? { ...process.env, ...env } : process.env });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? String(result.error) : ""),
  };
};

/** The outcome of a rule: ok, with a message to print either way. */
export type Verdict = { ok: boolean; message: string };

export type ReleaseTag = { tag: string; core: [number, number, number]; rc: number | null };

const TAG_SHAPE = /^v(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;

/** A release tag vX.Y.Z or vX.Y.Z-rc.N, or null for any other name. */
export function parseTag(tag: string): ReleaseTag | null {
  const match = TAG_SHAPE.exec(tag.trim());
  if (!match) return null;
  return {
    tag: tag.trim(),
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    rc: match[4] === undefined ? null : Number(match[4]),
  };
}

/** Release order: negative when a is older. A stable release sorts after its rcs. */
export function compareTags(a: ReleaseTag, b: ReleaseTag): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i]! - b.core[i]!;
  if (a.rc === b.rc) return 0;
  if (a.rc === null) return 1;
  if (b.rc === null) return -1;
  return a.rc - b.rc;
}

/** The newest tag of the same kind (stable or rc) older than `tag`, or undefined when there is none. */
export function previousTag(tag: string, tags: readonly string[]): string | undefined {
  const current = parseTag(tag);
  if (!current) throw new Error(`${tag} is neither vX.Y.Z nor vX.Y.Z-rc.N`);
  const isRc = current.rc !== null;
  let best: ReleaseTag | undefined;
  for (const name of tags) {
    const candidate = parseTag(name);
    if (!candidate || (candidate.rc !== null) !== isRc) continue;
    if (compareTags(candidate, current) >= 0) continue;
    if (!best || compareTags(candidate, best) > 0) best = candidate;
  }
  return best?.tag;
}

/** The note a release had before generated notes, and still gets when the API fails. */
export function fallbackNote(tag: string, sha: string): string {
  const parsed = parseTag(tag);
  const channel = parsed?.rc === null ? "stable" : "rc";
  return `tmb ${tag.replace(/^v/, "")} (${channel}) from ${SOURCE_REPO}@${sha}.`;
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The commit a tag points at, peeled through an annotated tag. */
function tagCommit(run: Runner, tag: string): string | undefined {
  const result = run("git", ["rev-list", "-n", "1", tag]);
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

/** Whether `tag` has a published prerelease in the release repo. */
function hasPrerelease(run: Runner, tag: string): boolean {
  const result = run("gh", ["release", "view", tag, "--repo", RELEASES_REPO, "--json", "isPrerelease", "-q", ".isPrerelease"]);
  return result.status === 0 && result.stdout.trim() === "true";
}

/** One workflow run from GitHub's actions API. */
type WorkflowRun = {
  id: number;
  name: string;
  path: string;
  workflow_id: number;
  head_branch: string | null;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
};

function describeRun(run: WorkflowRun): string {
  return `"${run.name}" (${run.html_url})`;
}

function isWorkflowRun(value: unknown): value is WorkflowRun {
  if (typeof value !== "object" || value === null) return false;
  const run = value as Record<string, unknown>;
  return Number.isSafeInteger(run.id) && Number.isSafeInteger(run.workflow_id)
    && typeof run.name === "string" && typeof run.path === "string" && typeof run.html_url === "string"
    && typeof run.head_sha === "string"
    && (run.head_branch === null || typeof run.head_branch === "string")
    && typeof run.status === "string" && (run.conclusion === null || typeof run.conclusion === "string");
}

/**
 * Why the release workflow or another workflow started by `rcTag` did not conclude success,
 * or undefined when all did. A tag push's runs carry the tag as their head_branch. A re-pushed tag
 * counts its newest run of each workflow. `runsToken`, when given, is the GH_TOKEN for this read alone.
 */
function rcRunsFailure(run: Runner, rcTag: string, sha: string, runsToken: string | undefined): string | undefined {
  const runs: WorkflowRun[] = [];
  const seen = new Set<number>();
  let total: number | undefined;
  for (let page = 1; total === undefined || runs.length < total; page++) {
    const endpoint = `repos/${SOURCE_REPO}/actions/runs?head_sha=${sha}&event=push&per_page=100`;
    const args = ["api", page === 1 ? endpoint : `${endpoint}&page=${page}`];
    const result = runsToken ? run("gh", args, { GH_TOKEN: runsToken }) : run("gh", args);
    if (result.status !== 0) return `could not read the workflow runs of ${rcTag}: ${result.stderr.trim() || `exit ${result.status}`}`;
    try {
      const parsed = JSON.parse(result.stdout) as { total_count?: number; workflow_runs?: unknown[] };
      if (!Number.isSafeInteger(parsed.total_count) || parsed.total_count === undefined || parsed.total_count < 0 || parsed.total_count > 1000
        || !Array.isArray(parsed.workflow_runs) || !parsed.workflow_runs.every(isWorkflowRun)) throw new Error("invalid run list or count");
      if (total !== undefined && total !== parsed.total_count) throw new Error("run count changed");
      total = parsed.total_count;
      const expected = Math.min(100, total - runs.length);
      if (parsed.workflow_runs.length !== expected) throw new Error("incomplete page");
      for (const candidate of parsed.workflow_runs) {
        if (seen.has(candidate.id)) throw new Error("duplicate run across pages");
        seen.add(candidate.id);
        runs.push(candidate);
      }
    } catch (error) {
      return `could not read the workflow runs of ${rcTag}: GitHub's answer is not a complete run list (${(error as Error).message})`;
    }
  }
  const newest = new Map<number, WorkflowRun>();
  for (const candidate of runs) {
    if (candidate.head_branch !== rcTag || candidate.head_sha !== sha) continue;
    const kept = newest.get(candidate.workflow_id);
    if (!kept || candidate.id > kept.id) newest.set(candidate.workflow_id, candidate);
  }
  if (newest.size === 0) return `${rcTag} has no workflow runs in ${SOURCE_REPO}`;
  const latestRuns = [...newest.values()];
  const unfinished = latestRuns.filter((r) => r.status !== "completed");
  if (unfinished.length > 0) {
    return `${rcTag}'s tag workflow run ${unfinished.map(describeRun).join(", ")} has not finished. Wait for it, then push the stable tag again.`;
  }
  const red = latestRuns.filter((r) => r.conclusion !== "success");
  if (red.length > 0) {
    const named = red.map((r) => `${describeRun(r)} concluded ${r.conclusion ?? "with no conclusion"}`).join(", ");
    return `${rcTag}'s tag workflow run ${named}. Fix on dev and cut a new rc.`;
  }
  if (!latestRuns.some((r) => r.path.split("@", 1)[0] === RELEASE_WORKFLOW_PATH)) {
    return `${rcTag} has no release workflow run (${RELEASE_WORKFLOW_PATH}) on ${sha}. Cut an rc and let it pass before promoting it.`;
  }
  return undefined;
}

/**
 * A stable tag may publish only on a commit that passed rc: an rc tag of the same version on the
 * commit, with its published prerelease, whose release workflow and all other tag workflows
 * concluded success. The runs are read with `runsToken` when it is given, else with the ambient GH_TOKEN.
 */
export function checkStable(tag: string, sha: string, run: Runner, runsToken?: string): Verdict {
  const parsed = parseTag(tag);
  if (!parsed) return { ok: false, message: `${tag} is neither vX.Y.Z nor vX.Y.Z-rc.N` };
  if (parsed.rc !== null) return { ok: true, message: `${tag} is an rc: no rc is needed before it` };
  const commit = sha.trim();
  if (!commit) return { ok: false, message: `no commit given for ${tag}` };

  const listed = run("git", ["tag", "--list", `${parsed.tag}-rc.*`]);
  if (listed.status !== 0) return { ok: false, message: `git tag --list failed: ${listed.stderr.trim()}` };
  const rcTags = lines(listed.stdout)
    .map(parseTag)
    .filter((t): t is ReleaseTag => t !== null && t.rc !== null && compareTags({ ...t, rc: null }, parsed) === 0)
    .sort((a, b) => compareTags(b, a));
  if (rcTags.length === 0) {
    return { ok: false, message: `${tag} is refused: no rc tag ${tag}-rc.N exists. Cut an rc on ${commit} and let it publish first.` };
  }

  const onCommit = rcTags.filter((t) => tagCommit(run, t.tag) === commit);
  if (onCommit.length === 0) {
    const names = rcTags.map((t) => t.tag).join(", ");
    return {
      ok: false,
      message: `${tag} is refused: no rc tag of ${tag} points at ${commit} (${names} point at other commits). Tag ${tag} on the commit an rc passed.`,
    };
  }
  const published = onCommit.filter((t) => hasPrerelease(run, t.tag));
  if (published.length === 0) {
    const names = onCommit.map((t) => t.tag).join(", ");
    return {
      ok: false,
      message: `${tag} is refused: ${names} points at ${commit} but has no published prerelease in ${RELEASES_REPO}.`,
    };
  }
  const failures: string[] = [];
  for (const rc of published) {
    const failure = rcRunsFailure(run, rc.tag, commit, runsToken);
    if (failure === undefined) return { ok: true, message: `${tag} on ${commit} passed as ${rc.tag}` };
    failures.push(failure);
  }
  return { ok: false, message: `${tag} is refused: no rc on ${commit} passed. ${failures.join(" ")}` };
}

/** GitHub's generated notes since the previous tag of the same kind, or the one-line note when the API fails. */
export function releaseNotes(tag: string, sha: string, run: Runner): { notes: string; generated: boolean; warning?: string } {
  const listed = run("git", ["tag", "--list", "v*"]);
  const previous = listed.status === 0 ? previousTag(tag, lines(listed.stdout)) : undefined;
  const args = ["api", `repos/${SOURCE_REPO}/releases/generate-notes`, "-f", `tag_name=${tag}`];
  if (previous) args.push("-f", `previous_tag_name=${previous}`);
  args.push("-q", ".body");
  const result = run("gh", args);
  const body = result.stdout.trim();
  if (result.status === 0 && body !== "") return { notes: body, generated: true };
  const reason = result.status === 0 ? "it returned no notes" : result.stderr.trim() || `exit ${result.status}`;
  return { notes: fallbackNote(tag, sha), generated: false, warning: `the generate-notes API failed (${reason}); using the one-line note` };
}

/** Fast-forwards origin's main to `sha`; refuses when main is not an ancestor of it. */
export function moveMain(sha: string, run: Runner): Verdict {
  const target = sha.trim();
  if (!target) return { ok: false, message: "no commit given to move main to" };
  const fetched = run("git", ["fetch", "origin", "main"]);
  if (fetched.status !== 0) return { ok: false, message: `could not fetch origin's main: ${fetched.stderr.trim()}` };
  const ancestor = run("git", ["merge-base", "--is-ancestor", "FETCH_HEAD", target]);
  if (ancestor.status === 1) return { ok: false, message: mainMovedMessage(target) };
  if (ancestor.status !== 0) return { ok: false, message: `git merge-base failed: ${ancestor.stderr.trim()}` };
  const pushed = run("git", ["push", "origin", `${target}:refs/heads/main`]);
  if (pushed.status !== 0) return { ok: false, message: pushFailureMessage(target, pushed.stderr) };
  return { ok: true, message: `main moved to ${target}` };
}

/** Also the message when main moves between the fetch and the push: the cause and the remedy are the same. */
function mainMovedMessage(target: string): string {
  return `main cannot fast-forward to ${target}: main has commits that ${target} does not. Nothing was pushed and the release stays published; settle main by hand.`;
}

// GitHub's refusal for a protected branch says GH006 or "protected branch"; git's for a moved branch says one of the others.
const PROTECTED_MAIN = /GH006|protected branch/i;
const MOVED_MAIN = /\[rejected\]|non-fast-forward|fetch first/i;

function pushFailureMessage(target: string, stderr: string): string {
  if (PROTECTED_MAIN.test(stderr)) {
    return `main is protected: GitHub refused to move it to ${target}, since the workflow's token cannot push to a protected main. Nothing was pushed and the release stays published; settle main by hand.`;
  }
  if (MOVED_MAIN.test(stderr)) return mainMovedMessage(target);
  return `pushing ${target} to main failed: ${stderr.trim()}`;
}

const USAGE = "usage: release-rules.ts check-stable <tag> <sha> | notes <tag> | move-main <sha>";

export function main(argv: readonly string[], run: Runner = spawnRunner, env: NodeJS.ProcessEnv = process.env): number {
  const [command, ...rest] = argv;
  if (command === "check-stable" && rest.length === 2) return report(checkStable(rest[0]!, rest[1]!, run, env[RUNS_TOKEN_VAR]?.trim() || undefined));
  if (command === "move-main" && rest.length === 1) return report(moveMain(rest[0]!, run));
  if (command === "notes" && rest.length === 1) {
    const tag = rest[0]!;
    if (!parseTag(tag)) {
      console.error(`${tag} is neither vX.Y.Z nor vX.Y.Z-rc.N`);
      return 1;
    }
    const sha = env.GITHUB_SHA?.trim() || tagCommit(run, tag) || "unknown";
    const result = releaseNotes(tag, sha, run);
    if (result.warning) console.error(result.warning);
    console.log(result.notes);
    return 0;
  }
  console.error(USAGE);
  return 2;
}

function report(verdict: Verdict): number {
  if (verdict.ok) console.log(verdict.message);
  else console.error(verdict.message);
  return verdict.ok ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
