// Which base commits were compared with a repo's areas and concepts, and which are left: `tmb index --commits`
// remembers what it compared, and a planner's session start says what no run compared yet. Base commits are the
// first-parent commits of the base branch.
import { type Area, listAreas, listConcepts } from "../graph/index.ts";
import { baseCommit, DAY_MS, gitFailure, runGit, runningName } from "../platform/index.ts";
import { type ComparedRange, HUMAN, type RepoCompared, type Store } from "../record/index.ts";
import { shellWord } from "../team/index.ts";
import type { Repo } from "../workspace/index.ts";
import type { GraphDatabase } from "./knowledge-renewal.ts";
import type { ComparedCommits } from "./outdated-entries.ts";
import { oneLineText } from "./one-line-text.ts";

/** How far back the comparison starts in a repo where no run compared a commit yet. */
export const NEVER_COMPARED_START_MS = 7 * DAY_MS;
/** How many groups of areas a repo's line names, and how many areas in one group. */
export const GROUPS_NAMED_MAX = 5;
export const AREAS_NAMED_MAX = 5;

/** Said once beside the lines of notComparedLine. */
export const WITHOUT_AREA_NOTE = "A run without `--area` counts as compared for all areas.";

/** The base commits after `start`, oldest first; `kept` is what the record holds of them, null when it holds nothing that still applies. */
type Counted = { readonly start: string; readonly commits: readonly string[]; readonly kept: RepoCompared | null };

/**
 * Remembers that a run compared the base commits in `compared`, for `area` and those nested in it, or for all
 * areas without it. A range that holds no base commit, such as one commit inside a merged branch, leaves nothing.
 */
export function rememberCompared(store: Store, repo: Repo, area: string | undefined, { from, to }: ComparedCommits, now: Date = new Date()): void {
  const read = runGit(repo.dir, ["rev-list", to, ...(from === null ? [] : [`^${from}`])], undefined, { maxOutputBytes: Infinity });
  if (!read.ok) throw new Error(`git could not list the compared commits: ${gitFailure(read)}`);
  const inRange = new Set(read.stdout.split("\n"));
  // The base branch is read under the write lock: a run that read it earlier would drop what one that saw newer commits stored.
  store.transaction(() => {
    const newest = newestBaseCommit(repo);
    const base = newest === null ? null : firstParentCommits(repo.dir, newest, null);
    if (newest === null || base === null) throw new Error("git could not read the base branch");
    if (!base.some((commit) => inRange.has(commit))) return;
    store.comparedCommits.change(store.registerRepo(HUMAN, repo.name), (stored) => {
      const counted = countedCommits(repo.dir, newest, stored, now);
      if (counted === null) throw new Error("git could not read the base branch");
      return withRun(counted, area, inRange);
    });
  });
}

/** What is kept once a run compared the commits `inRange`. `start` moves past what all areas have, so the row stays small. */
function withRun({ start, commits, kept }: Counted, area: string | undefined, inRange: ReadonlySet<string>): RepoCompared {
  const now = commits.filter((commit) => inRange.has(commit));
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

/** The first-parent commits up to `newest`, oldest first: all of them, or those after `after`. Null when `after` is not one of them, or git cannot read them. */
function firstParentCommits(dir: string, newest: string, after: string | null): string[] | null {
  const read = runGit(dir, ["rev-list", "--first-parent", "--reverse", "--parents", newest, ...(after === null ? [] : [`^${after}`])], undefined, { maxOutputBytes: Infinity });
  if (!read.ok) return null;
  const lines = read.stdout === "" ? [] : read.stdout.split("\n").map((line) => line.split(" "));
  const follows = lines.length === 0 ? newest : lines[0]![1];
  return after !== null && follows !== after ? null : lines.map(([commit]) => commit!);
}

/** Areas with the same commits left: how many, and the commit before the first of them. */
type Group = { readonly areas: string[]; readonly left: number; readonly since: string };

/**
 * The one line on the base commits not compared yet in a repo, by area, with the command that compares them; null
 * when none is left, when the graph has no area and no concept, and when git or the record cannot be read.
 */
export function notComparedLine(db: GraphDatabase, store: Store, repo: Repo, now: Date = new Date()): string | null {
  try {
    const areas = listAreas(db);
    // The area of the tests is in every graph, before anyone described the project.
    const named = areas.filter(({ builtin }) => !builtin);
    if (named.length === 0 && listConcepts(db).length === 0) return null;
    const newest = newestBaseCommit(repo);
    if (newest === null) return null;
    const repoId = store.findRepo(repo.name);
    const counted = countedCommits(repo.dir, newest, repoId === null ? null : store.comparedCommits.of(repoId), now);
    if (counted === null) return null;

    const { groups, others } = groupsOf(counted, areas, named);
    const withLeft = [...groups, ...(others === null ? [] : [others])].filter(({ left }) => left > 0);
    if (withLeft.length === 0) return null;
    // From the earliest commit named, so that the command as printed misses no commit for any area.
    const starts = new Set(withLeft.map(({ since }) => since));
    const earliest = [counted.start, ...counted.commits].find((commit) => starts.has(commit))!;
    const command = [runningName(), "index", ...(repo.name === null ? [] : [shellWord(oneLineText(repo.name))]), "--commits", `${short(earliest)}..${short(newest)}`, ...(named.length === 0 ? [] : ["--area <your area>"])].join(" ");
    const narrower = starts.size > 1 ? "; the commit named for your area may start the range instead" : "";
    return `Base commits not compared with the areas and concepts yet: ${groupsText(groups, others, named.length > 0)}. Run \`${command}\` and update what it lists${narrower}.`;
  } catch {
    return null;
  }
}

/** The areas by what is left for them, the most first; `others` are those no run was for, themselves or an area they are nested in, and null when there is none. */
function groupsOf({ start, commits, kept }: Counted, areas: readonly Area[], named: readonly Area[]): { groups: Group[]; others: Group | null } {
  const read = rangeReader(start, commits);
  const forAll = read(kept?.all);
  const comparedFor = new Map(Object.entries(kept?.areas ?? {}).map(([name, ranges]) => [name, read(ranges)]));
  const parentOf = new Map(areas.map(({ name, parent }) => [name, parent]));
  const comparedAround = (name: string | null): Set<string>[] => (name === null ? [] : [comparedFor.get(name) ?? new Set<string>(), ...comparedAround(parentOf.get(name) ?? null)]);
  const groupFor = (compared: readonly ReadonlySet<string>[]): Group => {
    const isLeft = (commit: string) => !forAll.has(commit) && !compared.some((each) => each.has(commit));
    const first = commits.findIndex(isLeft);
    return { areas: [], left: commits.filter(isLeft).length, since: commits[first - 1] ?? start };
  };

  const others = groupFor([]);
  const groups = new Map<string, Group>();
  let hasOthers = named.length === 0;
  for (const { name } of named) {
    const group = groupFor(comparedAround(name));
    if (group.left === others.left) {
      hasOthers = true;
      continue;
    }
    const key = `${group.left} ${group.since}`;
    if (!groups.has(key)) groups.set(key, group);
    groups.get(key)!.areas.push(name);
  }
  return { groups: [...groups.values()].sort((a, b) => b.left - a.left), others: hasOthers ? others : null };
}

function groupsText(groups: readonly Group[], others: Group | null, hasAreas: boolean): string {
  const said = ({ left, since }: Group, areas: string) => `${left}${areas}${left === 0 ? "" : ` since ${short(since)}`}`;
  const parts = groups.slice(0, GROUPS_NAMED_MAX).map((group) => {
    const unnamed = group.areas.length - AREAS_NAMED_MAX;
    return said(group, ` for ${group.areas.slice(0, AREAS_NAMED_MAX).map(oneLineText).join(", ")}${unnamed > 0 ? ` and ${unnamed} more` : ""}`);
  });
  const unnamed = groups.slice(GROUPS_NAMED_MAX).flatMap(({ areas }) => areas).length;
  if (unnamed > 0) parts.push(`fewer for ${unnamed} more area${unnamed === 1 ? "" : "s"}`);
  if (others !== null) parts.push(said(others, !hasAreas ? "" : groups.length === 0 ? " for all areas" : " for all other areas"));
  return parts.join("; ");
}

const short = (commit: string): string => commit.slice(0, 12);
