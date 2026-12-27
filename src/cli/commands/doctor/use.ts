// Whether tmb is being used (trustmybot/tmb#257): work on the repos' base branches that went
// around the record, with no task. It reads only and is a warning at most: tmb does not own the
// repos, and a push typed by hand stays allowed. It also holds the project finding, the count
// wording and the project's repos the other use checks share.
import path from "node:path";
import { inGitWorkTree, parseRemoteUrl, repoBaseBranch, repoDirOf, runGit, scanRepos, type Settings, skippedGateLine, skippedGates, type Store, workingRepos } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";

export const finding = (check: string, rest: Omit<Finding, "check" | "scope">): Finding => ({ check, scope: "project", ...rest });

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** The repos the project's work happens in: a workspace's named repos, a folder's unnamed ones, or the project folder (named null). */
export function reposOf(projectDir: string, settings: Settings): (string | null)[] {
  if (settings.repos !== null) return workingRepos(settings.repos);
  if (!inGitWorkTree(projectDir)) return scanRepos(projectDir);
  return [null];
}

/** owner/name of a repo's origin, lower-cased; null when origin names no GitHub repository. */
function originOf(repoDir: string): string | null {
  const url = runGit(repoDir, ["config", "--get", "remote.origin.url"]);
  const parsed = url.ok ? parseRemoteUrl(url.stdout) : null;
  return parsed === null ? null : `${parsed.owner}/${parsed.name}`.toLowerCase();
}

/** The pull request numbers the record's tasks and feature branches opened, per owner/name. */
function recordedPulls(store: Store): Map<string, Set<number>> {
  const byRepo = new Map<string, Set<number>>();
  for (const url of store.pullRequestUrls()) {
    const found = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url.trim());
    if (found === null) continue;
    const key = `${found[1]}/${found[2]}`.toLowerCase();
    byRepo.set(key, (byRepo.get(key) ?? new Set()).add(Number(found[3])));
  }
  return byRepo;
}

function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

/** How many base-branch commits check 1 reads per repo, newest first; more is said, not read. */
export const WALK_CAP = 5000;

/** What git may print of a repo's history before its read stops: enough for millions of commits. */
const HISTORY_MAX_BYTES = 512 * 1024 * 1024;

/**
 * The commits the record holds as its own in a repo: tasks' recorded commits, and what each feature
 * branch not abandoned holds over its base. A project with no remote merges locally (trustmybot/tmb#183),
 * so a pull request number alone would not prove it.
 */
function recordedCommits(store: Store, repoDir: string, repo: string | null): Set<string> {
  const features = store.listFeatures().filter((feature) => feature.repo === repo && feature.state !== "abandoned");
  const own = heldOverBases(repoDir, features.map((feature) => ({ tip: `refs/heads/${feature.name}`, base: feature.baseCommit })));
  for (const task of store.listTasks()) if (task.repo === repo && task.commitSha !== null) own.add(task.commitSha);
  return own;
}

/**
 * The commits that at least one branch holds over its own base, as `git rev-list <tip> ^<base>` gives them for each,
 * in three git processes however many branches there are. A branch whose tip or base git does not know holds none.
 */
function heldOverBases(repoDir: string, branches: readonly { tip: string; base: string }[]): Set<string> {
  const held = new Set<string>();
  if (branches.length === 0) return held;
  const names = branches.flatMap(({ tip, base }) => [`${tip}^{commit}`, `${base}^{commit}`]);
  const found = runGit(repoDir, ["cat-file", "--batch-check"], undefined, { input: `${names.join("\n")}\n`, maxOutputBytes: HISTORY_MAX_BYTES });
  if (!found.ok) return held;
  const commits = found.stdout.split("\n").map((line) => /^([0-9a-f]{40,64}) commit \d+$/.exec(line)?.[1] ?? null);
  // One bit per branch: which tips, and which bases, reach a commit.
  const tips = new Map<string, bigint>();
  const bases = new Map<string, bigint>();
  const mark = (marks: Map<string, bigint>, sha: string, bits: bigint): void => void (bits !== 0n && marks.set(sha, (marks.get(sha) ?? 0n) | bits));
  branches.forEach((_, at) => {
    const [tip, base] = [commits[2 * at], commits[2 * at + 1]];
    if (tip == null || base == null || tip === base) return;
    mark(tips, tip, 1n << BigInt(at));
    mark(bases, base, 1n << BigInt(at));
  });
  if (tips.size === 0) return held;
  // What every base holds is no branch's own, so the read stops there; with no such commit it goes to the roots.
  const shared = runGit(repoDir, ["merge-base", "--octopus", ...bases.keys()]);
  const starts = [...tips.keys(), ...bases.keys(), ...(shared.ok && shared.stdout !== "" ? [`^${shared.stdout}`] : [])];
  // Children come before their parents, so a commit has every bit by the time it is read.
  const history = runGit(repoDir, ["rev-list", "--topo-order", "--parents", "--stdin"], undefined, { input: `${starts.join("\n")}\n`, maxOutputBytes: HISTORY_MAX_BYTES });
  if (!history.ok || history.stdout === "") return held;
  for (const line of history.stdout.split("\n")) {
    const [sha, ...parents] = line.split(" ");
    const [ofTips, ofBases] = [tips.get(sha!) ?? 0n, bases.get(sha!) ?? 0n];
    if ((ofTips & ~ofBases) !== 0n) held.add(sha!);
    for (const parent of parents) {
      mark(tips, parent, ofTips);
      mark(bases, parent, ofBases);
    }
    tips.delete(sha!);
    bases.delete(sha!);
  }
  return held;
}

/**
 * Commits on each repo's base branch since the record was made that are not the record's own, as a
 * count, a share and the newest one's date; and pull requests merged in that time with no task,
 * where gh is signed in. A commit is the record's own when it, or a parent it merged, is a task's
 * commit or a feature branch's, or its subject names a pull request of a task or feature branch in the record. Counting over
 * the record's whole life keeps one new task from hiding the work that went around it.
 */
export function workAroundCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding {
  const since = store.firstEntryAt();
  if (since === null) return finding("work around tmb", { status: "ok", summary: "the record is empty, so there is nothing to compare the repos with" });
  const after = Date.parse(since);
  const recorded = recordedPulls(store);
  const details: string[] = [];
  const gitAlone: string[] = [];
  const capped: string[] = [];
  let total = 0;
  let around = 0;
  let pulls = 0;
  let newest = 0;
  for (const repo of reposOf(projectDir, settings)) {
    const dir = repoDirOf(projectDir, repo);
    const name = repo ?? path.basename(projectDir);
    const base = repoBaseBranch(projectDir, settings, repo);
    if (base === null) continue;
    const origin = originOf(dir);
    const ours = origin === null ? new Set<number>() : (recorded.get(origin) ?? new Set<number>());
    const own = recordedCommits(store, dir, repo);
    // Full refs: git reads a short `origin/<base>` as a local branch of that name when there is one.
    const remoteRef = `refs/remotes/origin/${base}`;
    const ref = runGit(dir, ["rev-parse", "--verify", "--quiet", remoteRef]).ok ? remoteRef : `refs/heads/${base}`;
    const log = runGit(dir, ["log", "--first-parent", `--since=${since}`, `--max-count=${WALK_CAP}`, "--format=%H %P%x09%ct%x09%s", ref, "--"]);
    // git's --since is to the second and inclusive: a commit counts only when strictly after the record was made.
    const commits = (log.ok && log.stdout !== "" ? log.stdout.split("\n") : [])
      .map((line) => line.split("\t"))
      .map(([shas, time, subject]) => ({ shas: (shas ?? "").split(" "), at: Number(time) * 1000, subject: subject ?? "" }))
      .filter((commit) => commit.at > after);
    if (commits.length >= WALK_CAP) capped.push(name);
    const isOwn = (commit: { shas: string[]; subject: string }) =>
      commit.shas.some((sha) => own.has(sha)) || [...commit.subject.matchAll(/#(\d+)\b/g)].some((match) => ours.has(Number(match[1])));
    const outside = commits.filter((commit) => !isOwn(commit));
    total += commits.length;
    around += outside.length;
    for (const commit of outside) newest = Math.max(newest, commit.at);
    let repoPulls: number | null = null;
    const merged = env.mergedPulls?.(dir, since);
    if (merged === undefined) gitAlone.push("gh is not signed in");
    else if ("why" in merged) gitAlone.push(merged.why);
    else repoPulls = merged.numbers.filter((number) => !ours.has(number)).length;
    pulls += repoPulls ?? 0;
    if (outside.length > 0 || (repoPulls ?? 0) > 0) {
      const parts = [`${outside.length} of ${plural(commits.length, `commit on ${base}`, `commits on ${base}`)}`, ...(repoPulls === null ? [] : [plural(repoPulls, "pull request merged", "pull requests merged")])];
      details.push(`${name}: ${parts.join(", ")}`);
    }
  }
  const notes = [
    ...(gitAlone.length === 0 ? [] : [`git alone: ${[...new Set(gitAlone)].join("; ")}`]),
    ...(capped.length === 0 ? [] : [`only the newest ${WALK_CAP} commits read in ${capped.join(", ")}`]),
  ];
  const said = notes.length === 0 ? "" : ` (${notes.join("; ")})`;
  const from = `since the record was made (${dayOf(since)})`;
  if (around === 0 && pulls === 0) return finding("work around tmb", { status: "ok", summary: `every commit on a base branch ${from} is the record's own${said}` });
  const share = total === 0 ? 0 : Math.round((around / total) * 100);
  const counted = [
    ...(around > 0 ? [`${around} of ${plural(total, "commit")} on base branches (${share}%)`] : []),
    ...(pulls > 0 ? [plural(pulls, "pull request merged", "pull requests merged")] : []),
  ].join(" and ");
  const latest = around > 0 ? `; the newest commit is from ${dayOf(new Date(newest).toISOString())}` : "";
  return finding("work around tmb", {
    status: "warn",
    summary: `${counted} ${from} went around the record, with no task${latest}${said}`,
    details,
    fix: { say: "shown only: work the planner starts gets a task; a push typed by hand is still allowed, and the record does not hold it" },
  });
}

/** How many skipped gates the health check names; a project that used GitHub before tmb has hundreds. */
const SKIPPED_GATES_SHOWN = 10;

/**
 * Pull requests the record holds as merged into a repo's base branch whose head commit holds no
 * passing review and no waiver: a review gate that was skipped (trustmybot/tmb#70). Read from the
 * record's mirrored pull requests, reviews and waivers alone, never from the remote.
 */
export function skippedGateCheck(projectDir: string, store: Store, settings: Settings): Finding {
  const repos = new Set(reposOf(projectDir, settings));
  const gates = skippedGates(store, (repo) => (repos.has(repo) ? repoBaseBranch(projectDir, settings, repo) : null));
  if (gates.length === 0) return finding("skipped review gate", { status: "ok", summary: "every pull request the record holds as merged into a base branch had a passing review or a waiver on its head" });
  return finding("skipped review gate", {
    status: "warn",
    summary: `${plural(gates.length, "pull request")} merged into a base branch with no passing review or waiver on ${gates.length === 1 ? "its" : "their"} head`,
    details: skippedGateDetails(gates.map(skippedGateLine)),
    fix: { say: "shown only: review or waive the next change through tmb; the merge is the user's, and the record keeps it as it is" },
  });
}

/** The newest skipped gates' lines, from `lines` oldest first, and one line counting the older ones left out. */
function skippedGateDetails(lines: string[]): string[] {
  if (lines.length <= SKIPPED_GATES_SHOWN) return lines;
  const older = lines.length - SKIPPED_GATES_SHOWN;
  return [...lines.slice(-SKIPPED_GATES_SHOWN), `…and ${older} older ${older === 1 ? "one" : "ones"}`];
}
