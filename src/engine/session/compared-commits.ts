// Which base commits were compared with a repo's areas and concepts, and which are left: `tmb index` remembers them,
// and compares what is left with `--new`, and a planner's session start says how many are left. Base commits are the
// first-parent commits of the base branch.
import { type Area, listAreas, listConcepts } from "../graph/index.ts";
import { baseCommit, DAY_MS, gitFailure, runGit, runningName } from "../platform/index.ts";
import { type ComparedRange, HUMAN, type RepoCompared, type Store } from "../record/index.ts";
import { shellWord } from "../team/index.ts";
import type { Repo } from "../workspace/index.ts";
import type { GraphDatabase } from "./knowledge-renewal.ts";
import { type ComparedCommits, readBaseGraph } from "./outdated-entries.ts";
import { oneLineText } from "./one-line-text.ts";

/** How far back the comparison starts in a repo where no run compared a commit yet. */
export const NEVER_COMPARED_START_MS = DAY_MS;
/** How many groups of areas a repo's line names, and how many areas in one group. */
export const GROUPS_NAMED_MAX = 5;
export const AREAS_NAMED_MAX = 5;

const BASE_UNREADABLE = "git could not read the base branch";

/** The base commits after `start`, oldest first; `kept` is what the record holds of them, null when it holds nothing that still applies. */
type Counted = { readonly start: string; readonly commits: readonly string[]; readonly kept: RepoCompared | null };

/**
 * Remembers the base commits that `from` to `to` holds as compared, for `area` and those nested in it, or for all
 * areas without it. Returns how many those are: 0 leaves the record as it is, as for one commit inside a merged branch.
 */
export function rememberCompared(store: Store, repo: Repo, area: string | undefined, { from, to }: ComparedCommits, now: Date = new Date()): number {
  const inRange = commitsOf(repo.dir, to, from);
  // The base branch is read under the write lock: a run that read it earlier would drop what one that saw newer commits stored.
  return store.transaction(() => {
    const newest = newestBaseCommit(repo);
    const base = newest === null ? null : firstParentLine(repo.dir, newest, null);
    if (newest === null || base === null) throw new Error(BASE_UNREADABLE);
    const held = heldWhole(repo.dir, base, from, inRange);
    if (held.size === 0) return 0;
    store.comparedCommits.change(store.registerRepo(HUMAN, repo.name), (stored) => {
      const counted = countedCommits(repo.dir, newest, stored, now);
      if (counted === null) throw new Error(BASE_UNREADABLE);
      return withRun(counted, area, held);
    });
    return held.size;
  });
}

function commitsOf(dir: string, to: string, from: string | null): Set<string> {
  const read = runGit(dir, ["rev-list", to, ...(from === null ? [] : [`^${from}`])], undefined, { maxOutputBytes: Infinity });
  if (!read.ok) throw new Error(`git could not list the compared commits: ${gitFailure(read)}`);
  return new Set(read.stdout === "" ? [] : read.stdout.split("\n"));
}

/** The commits of `base` in the range from `from` whose whole change is in it: a range that starts inside a merged branch holds the merge, but not all it brought in. */
function heldWhole(dir: string, base: readonly BaseCommit[], from: string | null, inRange: ReadonlySet<string>): Set<string> {
  const startsOnBase = from === null || base.some(({ commit }) => commit === from);
  const isWhole = ({ commit, parents }: BaseCommit): boolean => {
    const [first, ...merged] = parents;
    if (!inRange.has(commit)) return false;
    if (first === undefined || first === from) return true;
    return inRange.has(first) && (startsOnBase || merged.length === 0 || commitsOf(dir, commit, first).isSubsetOf(inRange));
  };
  return new Set(base.filter(isWhole).map(({ commit }) => commit));
}

/** What is kept once the base commits `held` were compared. `start` moves past what all areas have, so the row stays small. */
function withRun({ start, commits, kept }: Counted, area: string | undefined, held: ReadonlySet<string>): RepoCompared {
  const now = commits.filter((commit) => held.has(commit));
  const read = rangeReader(start, commits);
  const all = new Set([...read(kept?.all), ...(area === undefined ? now : [])]);
  const areas = new Map(Object.entries(kept?.areas ?? {}).map(([name, ranges]) => [name, read(ranges)]));
  if (area !== undefined) areas.set(area, new Set([...(areas.get(area) ?? []), ...now]));

  const firstLeft = commits.findIndex((commit) => !all.has(commit));
  const passed = firstLeft === -1 ? commits.length : firstLeft;
  const newStart = commits[passed - 1] ?? start;
  const left = commits.slice(passed);
  const addsToAll = [...areas].filter(([, compared]) => left.some((commit) => compared.has(commit) && !all.has(commit)));
  return { start: newStart, all: rangesOf(newStart, left, all), areas: Object.fromEntries(addsToAll.map(([name, compared]) => [name, rangesOf(newStart, left, compared)])) };
}

/** The runs of neighbours in `commits`, which follow `start`, that `compared` holds. */
function rangesOf(start: string, commits: readonly string[], compared: ReadonlySet<string>): ComparedRange[] {
  const ranges: ComparedRange[] = [];
  commits.forEach((commit, at) => {
    if (!compared.has(commit)) return;
    const after = commits[at - 1] ?? start;
    const last = ranges.at(-1);
    if (last?.to === after) last.to = commit;
    else ranges.push({ after, to: commit });
  });
  return ranges;
}

/** Reads kept ranges as the commits they hold; a range with an end that left the base branch holds none. */
function rangeReader(start: string, commits: readonly string[]): (ranges: readonly ComparedRange[] | undefined) => Set<string> {
  const placeOf = new Map([start, ...commits].map((commit, place) => [commit, place]));
  return (ranges = []) =>
    new Set(
      ranges.flatMap(({ after, to }) => {
        const [first, last] = [placeOf.get(after), placeOf.get(to)];
        return first === undefined || last === undefined ? [] : commits.slice(first, last);
      }),
    );
}

const newestBaseCommit = ({ dir, baseBranch }: Repo): string | null => (baseBranch === null ? null : baseCommit(dir, baseBranch));

/** What the record holds of a repo; null before the first run that compared a base commit. */
function keptOf(store: Store, repo: Repo): RepoCompared | null {
  const id = store.findRepo(repo.name);
  return id === null ? null : store.comparedCommits.of(id);
}

/**
 * The commits that count: those after the kept start, or, with none that is still on the base branch, after its last
 * commit of NEVER_COMPARED_START_MS ago, or after its first commit when it is younger. Null when git cannot read them.
 */
function countedCommits(dir: string, newest: string, stored: RepoCompared | null, now: Date): Counted | null {
  const sinceStored = stored === null ? null : firstParentCommits(dir, newest, stored.start);
  if (stored !== null && sinceStored !== null) return { start: stored.start, commits: sinceStored, kept: stored };
  const before = new Date(now.getTime() - NEVER_COMPARED_START_MS).toISOString();
  const old = runGit(dir, ["rev-list", "-1", "--first-parent", `--before=${before}`, newest]);
  if (!old.ok) return null;
  const commits = firstParentCommits(dir, newest, old.stdout === "" ? null : old.stdout);
  if (commits === null) return null;
  return old.stdout === "" ? { start: commits[0]!, commits: commits.slice(1), kept: null } : { start: old.stdout, commits, kept: null };
}

/** The commits of firstParentLine, without their parents. */
const firstParentCommits = (dir: string, newest: string, after: string | null): string[] | null => firstParentLine(dir, newest, after)?.map(({ commit }) => commit) ?? null;

type BaseCommit = { readonly commit: string; readonly parents: readonly string[] };

/** The first-parent commits up to `newest`, oldest first: all of them, or those after `after`. Null when `after` is not one of them, or git cannot read them. */
function firstParentLine(dir: string, newest: string, after: string | null): BaseCommit[] | null {
  const read = runGit(dir, ["rev-list", "--first-parent", "--reverse", "--parents", newest, ...(after === null ? [] : [`^${after}`])], undefined, { maxOutputBytes: Infinity });
  if (!read.ok) return null;
  const line = read.stdout === "" ? [] : read.stdout.split("\n").map((each) => each.split(" ")).map(([commit, ...parents]) => ({ commit: commit!, parents }));
  const follows = line.length === 0 ? newest : line[0]!.parents[0];
  return after !== null && follows !== after ? null : line;
}

/** Reads the commits left for an area, by its name; those left for an area no run was for, itself or one it is nested in, by null. */
function leftReader({ start, commits, kept }: Counted, areas: readonly Area[]): (area: string | null) => string[] {
  const read = rangeReader(start, commits);
  const forAll = read(kept?.all);
  const comparedFor = new Map(Object.entries(kept?.areas ?? {}).map(([name, ranges]) => [name, read(ranges)]));
  const parentOf = new Map(areas.map(({ name, parent }) => [name, parent]));
  const comparedAround = (name: string | null): Set<string>[] => (name === null ? [] : [comparedFor.get(name) ?? new Set<string>(), ...comparedAround(parentOf.get(name) ?? null)]);
  return (area) => {
    const compared = [forAll, ...comparedAround(area)];
    return commits.filter((commit) => !compared.some((each) => each.has(commit)));
  };
}

/** The areas the project's planner wrote: the area of the tests is in every graph, before anyone described the project. */
const writtenAreas = (areas: readonly Area[]): Area[] => areas.filter(({ builtin }) => !builtin);

/**
 * What `tmb index --new` compares: from the commit before the first one left for `area`, or without it for any area,
 * to the newest base commit. Null when none is left, and when the graph has no base layer yet.
 */
export function commitsLeft(projectDir: string, store: Store, repo: Repo, area: string | undefined, now: Date = new Date()): ComparedCommits | null {
  return readBaseGraph(projectDir, repo, (db) => {
    const newest = newestBaseCommit(repo);
    const counted = newest === null ? null : countedCommits(repo.dir, newest, keptOf(store, repo), now);
    if (newest === null || counted === null) throw new Error(BASE_UNREADABLE);
    const areas = listAreas(db);
    const leftFor = leftReader(counted, areas);
    const written = writtenAreas(areas).map(({ name }) => name);
    const asked = area !== undefined ? [area] : written.length > 0 ? written : [null];
    const left = new Set(asked.flatMap(leftFor));
    const first = counted.commits.findIndex((commit) => left.has(commit));
    return first === -1 ? null : { from: counted.commits[first - 1] ?? counted.start, to: newest };
  });
}

/** The base commits of a repo that are left to compare. */
export type NotCompared = {
  /** The repo's name in a workspace; null in a project of one repo. */
  readonly repo: string | null;
  /** The most left for any area. */
  readonly most: number;
  /** How many are left for which areas, with the command that lists what they made outdated. */
  readonly line: string;
};

/** What is left to compare in a repo; null when nothing is, when the graph has no area and no concept, and when git or the record cannot be read. */
export function notCompared(db: GraphDatabase, store: Store, repo: Repo, now: Date = new Date()): NotCompared | null {
  try {
    const areas = listAreas(db);
    const written = writtenAreas(areas);
    if (written.length === 0 && listConcepts(db).length === 0) return null;
    const newest = newestBaseCommit(repo);
    const counted = newest === null ? null : countedCommits(repo.dir, newest, keptOf(store, repo), now);
    if (counted === null) return null;

    const { groups, others } = groupsOf(leftReader(counted, areas), written);
    const most = Math.max(...groups.map(({ left }) => left), others ?? 0);
    if (most === 0) return null;
    const command = [runningName(), "index", ...(repo.name === null ? [] : [shellWord(oneLineText(repo.name))]), "--new", ...(written.length === 0 ? [] : ["--area <your area>"])].join(" ");
    const line = `Base commits not compared with the areas and concepts yet: ${groupsText(groups, others, written.length > 0)}. Run \`${command}\`, update what it lists, then run the command it ends with.`;
    return { repo: repo.name, most, line };
  } catch {
    return null;
  }
}

/** Areas with the same number of commits left. */
type Group = { readonly areas: string[]; readonly left: number };

/** The areas by how many commits are left for them, the most first; `others` is the number left for those no run was for, and null when there is none. */
function groupsOf(leftFor: (area: string | null) => string[], written: readonly Area[]): { groups: Group[]; others: number | null } {
  const leftForOthers = leftFor(null).length;
  const byLeft = new Map<number, string[]>();
  for (const { name } of written) {
    const left = leftFor(name).length;
    byLeft.set(left, [...(byLeft.get(left) ?? []), name]);
  }
  const hasOthers = written.length === 0 || byLeft.delete(leftForOthers);
  const groups = [...byLeft].map(([left, areas]) => ({ left, areas })).sort((a, b) => b.left - a.left);
  return { groups, others: hasOthers ? leftForOthers : null };
}

function groupsText(groups: readonly Group[], others: number | null, hasAreas: boolean): string {
  const count = (left: number) => (left === 0 ? "none" : String(left));
  const parts = groups.slice(0, GROUPS_NAMED_MAX).map(({ left, areas }) => {
    const unnamed = areas.length - AREAS_NAMED_MAX;
    return `${count(left)} for ${areas.slice(0, AREAS_NAMED_MAX).map(oneLineText).join(", ")}${unnamed > 0 ? ` and ${unnamed} more` : ""}`;
  });
  const leftOut = groups.slice(GROUPS_NAMED_MAX).flatMap(({ areas }) => areas).length;
  if (others !== null) {
    const areas = !hasAreas ? "" : groups.length === 0 ? " for all areas" : " for all other areas";
    parts.push(`${count(others)}${areas}${leftOut === 0 ? "" : ` but ${leftOut} not named here`}`);
  } else if (leftOut > 0) parts.push(`${leftOut} more area${leftOut === 1 ? "" : "s"} not named here`);
  return parts.join("; ");
}
