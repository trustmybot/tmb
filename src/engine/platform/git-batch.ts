// Git reads that answer for many branches or commits at once, so what a session start or a refresh of
// the branches costs in git processes depends on the number of repos, not of branches. Each answer is
// what the one-at-a-time read gives; when a batch fails, as when one branch names an object the repo
// lacks, each item is asked on its own.
import { resolveCommit, runGit } from "./git.ts";

/** The most output one batch may give: a big repo's refs, or the commits since its oldest open branch was cut. */
const BATCH_OUTPUT_BYTES = 512 * 1024 * 1024;

/** Runs `answer` once per repo folder on that repo's items, and returns the answers in the order of `items`. */
function perRepo<Item extends { dir: string }, Answer>(items: readonly Item[], answer: (dir: string, own: Item[]) => Answer[]): Answer[] {
  const answers = new Map<Item, Answer>();
  for (const [dir, own] of Map.groupBy(items, (item) => item.dir)) {
    const given = answer(dir, own);
    own.forEach((item, at) => answers.set(item, given[at]!));
  }
  return items.map((item) => answers.get(item)!);
}

/** A repo's branches and remote-tracking branches by full name, each with its commit, null for one that needs a read of its own; and the names in lower case. */
type Refs = { commits: ReadonlyMap<string, string | null>; folded: ReadonlySet<string> };

/**
 * The branches of each repo, local and remote-tracking, read in one git process at the first question
 * about the repo and held until `forget`. One belongs to one session start or one refresh: whoever
 * moves a ref, as a fetch does, calls `forget`, and no reader outlives the call that made it.
 */
export class RepoRefs {
  private readonly held = new Map<string, Refs | null>();

  /** The commit the ref `ref`, by its full name under refs/heads or refs/remotes, is at; null when it names none. */
  commitOf(dir: string, ref: string): string | null {
    const refs = this.refsOf(dir);
    if (refs === null || this.needsOwnRead(refs, ref)) return resolveCommit(dir, ref);
    return refs.commits.get(ref) ?? null;
  }

  /** Whether the repo has the ref; null when git cannot tell. */
  has(dir: string, ref: string): boolean | null {
    const refs = this.refsOf(dir);
    if (refs !== null && !this.needsOwnRead(refs, ref)) return refs.commits.has(ref);
    const shown = runGit(dir, ["show-ref", "--verify", "--quiet", ref]);
    return shown.ok ? true : shown.status === 1 ? false : null;
  }

  /** Drops what was read of the repo, for the next question to read again: after a step that may have moved a ref. */
  forget(dir: string): void {
    this.held.delete(dir);
  }

  /** A tag object is peeled by git alone, and only git knows whether the file system finds a name in another letter case. */
  private needsOwnRead(refs: Refs, ref: string): boolean {
    const commit = refs.commits.get(ref);
    return commit === null || (commit === undefined && refs.folded.has(ref.toLowerCase()));
  }

  private refsOf(dir: string): Refs | null {
    let refs = this.held.get(dir);
    if (refs === undefined) {
      const listed = runGit(dir, ["for-each-ref", "--format=%(objecttype) %(objectname) %(refname)", "refs/heads", "refs/remotes"], undefined, { maxOutputBytes: BATCH_OUTPUT_BYTES });
      refs = listed.ok ? parseRefs(listed.stdout) : null;
      this.held.set(dir, refs);
    }
    return refs;
  }
}

function parseRefs(listed: string): Refs {
  const commits = new Map<string, string | null>();
  for (const line of listed.split("\n")) {
    if (line === "") continue;
    const [type, object, ...name] = line.split(" ");
    commits.set(name.join(" "), type === "commit" ? object! : null);
  }
  return { commits, folded: new Set([...commits.keys()].map((name) => name.toLowerCase())) };
}

/** The objects `expressions` name, in their order, null for one that names none; null when git failed. */
function objectsOf(dir: string, expressions: readonly string[]): (string | null)[] | null {
  const read = runGit(dir, ["cat-file", "--batch-check=%(objectname)"], undefined, { input: `${expressions.join("\n")}\n`, maxOutputBytes: BATCH_OUTPUT_BYTES });
  const lines = read.stdout.split("\n");
  if (!read.ok || lines.length !== expressions.length) return null;
  return lines.map((line) => (/^[0-9a-f]+$/.test(line) ? line : null));
}

/** Whether the commit `ancestor` is reachable from `descendant` in the repo at `dir`. */
export type AncestryAsk = { dir: string; ancestor: string; descendant: string };

/** For each ask, whether the descendant holds the ancestor, as `git merge-base --is-ancestor` tells it; null when git cannot tell, as for a commit the repo lacks. */
export function ancestry(asks: readonly AncestryAsk[]): (boolean | null)[] {
  return perRepo(asks, (dir, own) => repoAncestry(dir, own) ?? own.map(askedAncestry));
}

function askedAncestry({ dir, ancestor, descendant }: AncestryAsk): boolean | null {
  const { ok, status } = runGit(dir, ["merge-base", "--is-ancestor", ancestor, descendant]);
  return ok ? true : status === 1 ? false : null;
}

function repoAncestry(dir: string, asks: readonly AncestryAsk[]): (boolean | null)[] | null {
  const names = [...new Set(asks.flatMap(({ ancestor, descendant }) => [ancestor, descendant]))];
  const objects = objectsOf(dir, names.map((name) => `${name}^{commit}`));
  if (objects === null) return null;
  const commitOf = new Map(names.map((name, at) => [name, objects[at]!]));
  const history = historyOf(dir, [...new Set(objects.filter((commit) => commit !== null))]);
  if (history === null) return null;
  const reached = new Map<string, ReadonlySet<string>>();
  return asks.map(({ ancestor, descendant }) => {
    const [from, to] = [commitOf.get(ancestor)!, commitOf.get(descendant)!];
    if (from === null || to === null) return null;
    if (from === to || from === history.shared) return true;
    if (!reached.has(to)) reached.set(to, reachableFrom(history.parents, to));
    return reached.get(to)!.has(from);
  });
}

/** The parents of each commit that `commits` reach past `shared`, a commit all of them hold; `shared` is null when there is none, and the parents then go back to the root commits. */
type History = { shared: string | null; parents: ReadonlyMap<string, readonly string[]> };

/**
 * The part of the history that tells which of `commits` holds which. What lies below the shared commit
 * is left out: of `commits`, only the shared commit itself can be there, as every one of them holds it.
 */
function historyOf(dir: string, commits: readonly string[]): History | null {
  if (commits.length < 2) return { shared: null, parents: new Map() };
  const base = runGit(dir, ["merge-base", "--octopus", ...commits]);
  const shared = base.ok && base.stdout !== "" ? base.stdout.split("\n")[0]! : null;
  const input = [...commits, ...(shared === null ? [] : [`^${shared}`])].join("\n");
  const listed = runGit(dir, ["rev-list", "--parents", "--stdin"], undefined, { input: `${input}\n`, maxOutputBytes: BATCH_OUTPUT_BYTES });
  if (!listed.ok) return null;
  const parents = new Map<string, readonly string[]>();
  for (const line of listed.stdout.split("\n")) {
    const [commit, ...own] = line.split(" ");
    parents.set(commit!, own);
  }
  return { shared, parents };
}

function reachableFrom(parents: History["parents"], start: string): ReadonlySet<string> {
  const reached = new Set([start]);
  // A set gives the members added while it is walked too.
  for (const commit of reached) for (const parent of parents.get(commit) ?? []) reached.add(parent);
  return reached;
}

/** Whether merging `commit` into the commit `base` would change nothing, in the repo at `dir`. */
export type MergeAsk = { dir: string; base: string; commit: string };

/** For each ask, whether a merge of the commit leaves the base's files as they are; false when it conflicts or git cannot tell. Needs git 2.38 or later. */
export function mergesChangeNothing(asks: readonly MergeAsk[]): boolean[] {
  return perRepo(asks, (dir, own) => {
    const trees = objectsOf(dir, own.map(({ base }) => `${base}^{tree}`)) ?? own.map(() => null);
    const merged = mergedTrees(dir, own) ?? own.map(mergedTree);
    return own.map((_, at) => trees[at] !== null && merged[at] === trees[at]);
  });
}

const MERGE_TREE = ["merge-tree", "--write-tree", "--no-messages"] as const;

function mergedTree({ dir, base, commit }: MergeAsk): string | null {
  const merged = runGit(dir, [...MERGE_TREE, base, commit]);
  return merged.ok ? merged.stdout.split("\n")[0]! : null;
}

/** The tree of each clean merge, null for one that conflicts; null when git failed, as on git 2.38, which has no `--stdin` here, or on one merge it refuses. */
function mergedTrees(dir: string, asks: readonly MergeAsk[]): (string | null)[] | null {
  const read = runGit(dir, [...MERGE_TREE, "--stdin"], undefined, { input: asks.map(({ base, commit }) => `${base} ${commit}\n`).join(""), maxOutputBytes: BATCH_OUTPUT_BYTES });
  if (!read.ok) return null;
  // Each merge gives fields that end in NUL: 1 when clean or 0, the tree, one per conflicted file, then an empty one.
  const fields = read.stdout.split("\0");
  const trees: (string | null)[] = [];
  for (let at = 0; at + 1 < fields.length; at = fields.indexOf("", at) + 1) trees.push(fields[at] === "1" ? fields[at + 1]! : null);
  return trees.length === asks.length ? trees : null;
}
