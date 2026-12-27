// Reading feature branches and the base branch in git: the base a branch is cut from, a branch's
// folder and tip, and the feature branch a task starts on.
import path from "node:path";
import { runningName } from "../../platform/index.ts";
import { ancestry, fetchedRefs, gitFailure, type RepoRefs, runGit, upstreamRemotesOf } from "../../platform/index.ts";
import { issueRemoteOf, readSettings, repoOfRow } from "../../workspace/index.ts";
import { type BaseHeldBy, type Feature, OPEN_FEATURE_STATES, type Store, type TipOf } from "../../record/index.ts";
import { CLOSED_UNMERGED, FEATURE_OPEN, PR_OPEN, APPROVED, ORIGIN } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { changesBetween, type FileChange } from "./changed-files.ts";
import { branchRef, isAncestor } from "./fold.ts";

function howToStart(): string {
  return `start one with feature_start`;
}

/** The commit the base branch is at now, or a refusal naming why it cannot be read. */
export function baseBranchTip(projectDir: string, baseBranch: string, cutting: string): string {
  // A leading dash would reach git as an option, and no branch name starts with one.
  if (baseBranch.startsWith("-")) throw new HandlerError("refused", `the base branch ${baseBranch} is not a branch name; the planner sets another with settings_set, or the user sets base_branch in .tmb/config.toml`);
  const resolved = runGit(projectDir, ["rev-parse", "--verify", "--quiet", `${baseBranch}^{commit}`]);
  if (!resolved.ok) {
    const why = resolved.stderr === "" ? `it names no commit in the git repository at ${projectDir}` : gitFailure(resolved);
    throw new HandlerError("refused", `cannot cut ${cutting} from the base branch ${baseBranch}: ${why}`);
  }
  return resolved.stdout;
}


/**
 * The remotes that hold the base of a branch in `projectDir` (upstreamRemotesOf): origin, or on a
 * fork the upstream's. Refuses an upstream the clone has no remote for.
 */
export function baseRemotes(projectDir: string, issueRemote: string | null, baseBranch: string, cutting: string): { fork: boolean; remotes: string[] } {
  const upstream = upstreamRemotesOf(projectDir, issueRemote);
  if (upstream === null) return { fork: false, remotes: [ORIGIN] };
  if ("missing" in upstream) throw new HandlerError("refused", upstreamBaseRefusal(issueRemote!, baseBranch, cutting, upstream.missing));
  return { fork: true, remotes: upstream.remotes };
}

function upstreamBaseRefusal(issueRemote: string, baseBranch: string, cutting: string, missing: string): string {
  return `cannot cut ${cutting} from the base branch ${baseBranch} of ${issueRemote}, which issue_remote names as the repository the pull request opens on: ${missing}`;
}

/**
 * The commit a branch is cut from and takes in: the base branch of the repository its pull request
 * opens on, fetched first. That is origin's, or on a fork (issueRemote, as issueRemoteOf reads it)
 * the upstream's. The local base branch only when the repository is no fork and has no origin, or
 * origin does not have it: commits only the local or the fork's base holds sit below the branch's
 * baseCommit, so no review of the branch covers them, yet they would ride in its pull request. A
 * fetch that fails, offline say, leaves the fetched copy as it was.
 */
export function fetchedBase(projectDir: string, issueRemote: string | null, baseBranch: string, cutting: string): string {
  if (!baseBranch.startsWith("-")) {
    for (const remote of baseRemotes(projectDir, issueRemote, baseBranch, cutting).remotes) {
      runGit(projectDir, ["fetch", "--quiet", remote, `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`], { GIT_TERMINAL_PROMPT: "0" });
    }
  }
  return knownBase(projectDir, issueRemote, baseBranch, cutting);
}

/** The commit fetchedBase would give from what git holds now, without fetching. */
export function knownBase(projectDir: string, issueRemote: string | null, baseBranch: string, cutting: string): string {
  if (baseBranch.startsWith("-")) return baseBranchTip(projectDir, baseBranch, cutting);
  const { fork, remotes } = baseRemotes(projectDir, issueRemote, baseBranch, cutting);
  const [fetched] = fetchedRefs(projectDir, remotes, baseBranch);
  if (fetched !== undefined) return fetched;
  if (!fork) return baseBranchTip(projectDir, baseBranch, cutting);
  const refs = remotes.map((remote) => `${remote}/${baseBranch}`).join(" or ");
  throw new HandlerError("refused", upstreamBaseRefusal(issueRemote!, baseBranch, cutting, `the clone has no fetched ${refs}: that remote has no such branch, or it was never fetched`));
}

const NAMED_LOCAL_ONLY = 3;

/**
 * A warning naming the commits the local base branch holds that the fetched base (fetchedBase's
 * remote) lacks, which a branch cut from it leaves out; undefined when there are none, or no
 * fetched copy to compare with.
 */
export function localOnlyBaseWarning(projectDir: string, issueRemote: string | null, baseBranch: string): string | undefined {
  if (baseBranch.startsWith("-")) return undefined;
  const { remotes } = baseRemotes(projectDir, issueRemote, baseBranch, "the warning");
  const remote = remotes.find((each) => fetchedRefs(projectDir, [each], baseBranch).length > 0);
  if (remote === undefined) return undefined;
  const base = `${remote}/${baseBranch}`;
  const listed = runGit(projectDir, ["log", "--format=%h %s", `refs/remotes/${base}..${branchRef(baseBranch)}`]);
  if (!listed.ok || listed.stdout === "") return undefined;
  const lines = listed.stdout.split("\n");
  const named = lines.slice(0, NAMED_LOCAL_ONLY).join("; ");
  const more = lines.length > NAMED_LOCAL_ONLY ? `; and ${lines.length - NAMED_LOCAL_ONLY} more` : "";
  return `${lines.length} commit${lines.length === 1 ? "" : "s"} on the local ${baseBranch} that ${base} lacks (${named}${more}) were left out, because the branch is cut from ${base}; if they are meant to land, the user pushes them through a reviewed branch`;
}

/** The folder of the repo a feature branch was cut in. */
export function featureDir(store: Store, projectDir: string, feature: Feature): string {
  return repoOfRow(store, projectDir, feature).dir;
}

/** The commit the feature branch is at now, in the repo at `projectDir`; refuses when git no longer has it. */
export function featureTip(projectDir: string, feature: Feature): string {
  const resolved = runGit(projectDir, ["rev-parse", "--verify", "--quiet", `${branchRef(feature.name)}^{commit}`]);
  if (!resolved.ok) {
    const why = resolved.stderr === "" ? `the git repository at ${projectDir} has no branch ${feature.name}` : gitFailure(resolved);
    throw new HandlerError("refused", `cannot read the feature branch ${feature.name}: ${why}`);
  }
  return resolved.stdout;
}

/** Room for the paths of a large repo's tree, past the default of a spawned command's output. */
export const TREE_OUTPUT_BYTES = 256 * 1024 * 1024;

/** Whether a path, a folder's too, is in the tree of `commit`, from `dir`; the tree is read once, when first asked. */
export function pathsAt(dir: string, commit: string): (file: string) => boolean {
  let paths: ReadonlySet<string> | null = null;
  return (file) => {
    paths ??= new Set(runGit(dir, ["ls-tree", "-r", "-t", "--name-only", "-z", commit], undefined, { maxOutputBytes: TREE_OUTPUT_BYTES }).stdout.split("\0"));
    return paths.has(path.posix.normalize(file));
  };
}

/** `read`, run at the first call alone: each later one gives the same answer, or throws the same refusal. */
function once<T>(read: () => T): () => T {
  let answer: { value: T } | { refusal: unknown } | null = null;
  return () => {
    if (answer === null) {
      try {
        answer = { value: read() };
      } catch (refusal) {
        answer = { refusal };
      }
    }
    if ("refusal" in answer) throw answer.refusal;
    return answer.value;
  };
}

/** `read`, run once for each commit it is asked of. */
function oncePerCommit<T>(read: (commit: string) => T): (commit: string) => T {
  const answers = new Map<string, T>();
  return (commit) => {
    if (!answers.has(commit)) answers.set(commit, read(commit));
    return answers.get(commit)!;
  };
}

/**
 * What git says of a feature branch and its base branch at one moment: each question is asked when first needed, and once.
 * One call of a tool makes one and passes it on, so all it says is of one state even when a branch moves meanwhile. It never
 * outlives the call, and a check whether something moved since, as after the tests ran, takes a new one. `tip` is the
 * branch's tip when the caller read it already.
 */
export class BranchReading {
  /** The branch's tip; refuses when git no longer has the branch. */
  readonly tip: () => string;
  /** The tip of the base branch (knownBase), without fetching; refuses with why when git cannot read it. */
  readonly base: () => string;
  /** git's search for the commit the base and the tip share. */
  readonly shared: () => ReturnType<typeof runGit>;
  /** git's trial merge of the tip and the base, which changes no branch. */
  readonly trialMerge: () => ReturnType<typeof runGit>;
  /** Whether the tip holds a commit. */
  readonly tipHolds: (commit: string) => boolean;
  /** What changed from a commit to the tip; null when git cannot say. */
  readonly changesSince: (commit: string) => FileChange[] | null;
  /** Whether a path is in the tip's tree. */
  readonly isInTip: (file: string) => boolean;

  constructor(store: Store, dir: string, feature: Feature, tip?: string) {
    this.tip = once(() => tip ?? featureTip(dir, feature));
    this.base = once(() => knownBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`));
    this.shared = once(() => runGit(dir, ["merge-base", this.base(), this.tip()]));
    this.trialMerge = once(() => runGit(dir, ["merge-tree", "--write-tree", "--no-messages", this.base(), this.tip()]));
    this.tipHolds = oncePerCommit((commit) => isAncestor(dir, commit, this.tip()));
    this.changesSince = oncePerCommit((commit) => changesBetween(dir, commit, this.tip()));
    const treeOfTip = once(() => pathsAt(dir, this.tip()));
    this.isInTip = (file) => treeOfTip()(file);
  }
}

/** Reads each feature branch's tip in its repo's folder; null when git no longer has the branch. */
export function featureTipReader(store: Store, projectDir: string): TipOf {
  return (feature) => {
    try {
      return featureTip(featureDir(store, projectDir, feature), feature);
    } catch {
      return null;
    }
  };
}

/** Whether a tip holds the current head of its feature branch's base, as git holds it now, without fetching; null when the base cannot be read. */
export function baseHeldReader(store: Store, projectDir: string): BaseHeldBy {
  return (feature, tip) => {
    const dir = featureDir(store, projectDir, feature);
    let base: string;
    try {
      base = knownBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`);
    } catch {
      return null;
    }
    return isAncestor(dir, base, tip);
  };
}

/**
 * featureTipReader and baseHeldReader for one session start, which asks both of every open feature
 * branch: the tips come from `refs`, each base is read once, and the first question about a base
 * settles it for all the open branches together.
 */
export function openFeatureReaders(store: Store, projectDir: string, refs: RepoRefs): { tipOf: TipOf; baseHeldBy: BaseHeldBy } {
  const bases = new Map<string, string | null>();
  const baseOf = (dir: string, feature: Feature): string | null => {
    const issueRemote = issueRemoteOf(readSettings(store), feature.repo);
    const key = JSON.stringify([dir, issueRemote, feature.baseBranch]);
    if (!bases.has(key)) {
      try {
        bases.set(key, knownBase(dir, issueRemote, feature.baseBranch, `the feature branch ${feature.name}`));
      } catch {
        bases.set(key, null);
      }
    }
    return bases.get(key)!;
  };
  const tipOf: TipOf = (feature) => {
    try {
      return refs.commitOf(featureDir(store, projectDir, feature), branchRef(feature.name));
    } catch {
      return null;
    }
  };
  let held: Map<string, boolean | null> | null = null;
  const settleAll = (): Map<string, boolean | null> => {
    const read = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state)).flatMap((feature) => {
      const tip = tipOf(feature);
      if (tip === null) return [];
      const dir = featureDir(store, projectDir, feature);
      return [{ id: feature.id, dir, tip, base: baseOf(dir, feature) }];
    });
    const known = read.flatMap(({ id, dir, tip, base }) => (base === null ? [] : [{ id, dir, ancestor: base, descendant: tip }]));
    const answers = ancestry(known);
    return new Map<string, boolean | null>([...read.map(({ id }) => [id, null] as const), ...known.map(({ id }, at) => [id, answers[at] === true] as const)]);
  };
  return { tipOf, baseHeldBy: (feature) => (held ??= settleAll()).get(feature.id) ?? null };
}

/**
 * The feature branch a task starts on: the one named, or with none named the only one open (in
 * `repo` when the task names one). A branch named whose pull request closed without a merge takes
 * the task too: the task start moves it back to open (trustmybot/tmb#152). So does one whose pull
 * request is open, which stays pr_open: a fix task (trustmybot/tmb#168). Refuses none open,
 * several open, and a name the record does not hold open or closed.
 */
export function featureForTask(store: Store, name: string | undefined, repo?: string): Feature {
  const open = store.listFeatures(FEATURE_OPEN).filter((feature) => name !== undefined || repo === undefined || feature.repo === repo);
  const names = open.map((feature) => feature.name).join(", ");
  if (name !== undefined) {
    const feature = store.findFeature(name);
    if (!feature) {
      throw new HandlerError("not_found", `no feature branch ${name} in the record; ${open.length === 0 ? howToStart() : `the open ones are ${names}`}`);
    }
    if (feature.state !== FEATURE_OPEN && feature.state !== CLOSED_UNMERGED && feature.state !== PR_OPEN && feature.state !== APPROVED) {
      throw new HandlerError(
        "refused",
        `the feature branch ${name} is ${feature.state}; a task starts only on an open one, one whose pull request is open, one approved for a local merge, or one whose pull request closed without a merge`,
      );
    }
    return feature;
  }
  if (open.length === 1) return open[0]!;
  if (open.length === 0) throw new HandlerError("refused", `no feature branch is open, and every task is cut from one; ${howToStart()}, then start the task`);
  throw new HandlerError("refused", `${open.length} feature branches are open (${names}); name the one this task belongs to with feature`);
}

/** The refusal when the repo work is cut in has no base branch. */
export function noBaseBranch(repo: string | null): string {
  return repo === null
    ? `no base branch is set: the planner sets it with settings_set, or the user sets base_branch in .tmb/config.toml; in a project where \`${runningName()} init\` has not run, run it first`
    : `the repo ${repo} has no base branch set: the planner sets it in repos with settings_set, or the user sets repos.${JSON.stringify(repo)}.base_branch in .tmb/config.toml`;
}
