// Which areas and concepts of a repo's code graph named commits made outdated, for `tmb index --commits`: those the
// graph marks and the commits touched, and the concepts whose code the commits changed in place. The lines come from
// git alone, as code-graph's own diff of two commits takes a minute on a big repo and grows the graph file. Also what
// the command prints of it for another program, with the files the commits added that no concept covers (new-files.ts).
import { existsSync } from "node:fs";
import { type Area, BASE_LAYER, type Concept, graphDbPath, layerRow, listAreas, listConcepts, openGraphDbReadOnly, symbolAreaFilter, symbolsInFile } from "../graph/index.ts";
import { gitFailure, HandlerError, resolveCommit, runGit } from "../platform/index.ts";
import { minute, type Repo } from "../workspace/index.ts";
import { type GraphDatabase, knowledgeFlags } from "./knowledge-renewal.ts";
import { fileScope, newFilesWithoutConcept } from "./new-files.ts";

/** An area or a concept the compared commits made outdated: why, and the changed files that caused it. */
export type OutdatedEntry = { readonly name: string; readonly reason: string; readonly files: readonly string[] };

/** The two commits compared; `from` is null for the empty tree, before a root commit. */
export type ComparedCommits = { readonly from: string | null; readonly to: string };

export type OutdatedEntries = {
  /** Null when no commits were named, and then no entry is listed. */
  readonly compared: ComparedCommits | null;
  readonly areas: readonly OutdatedEntry[];
  readonly concepts: readonly OutdatedEntry[];
  /** How many more entries the commits made outdated, all of them in areas other than the one asked for. */
  readonly inOtherAreas: number;
  /** How many entries the graph marks that the commits did not touch, in the area asked for when one is. */
  readonly outdatedBefore: number;
  /** The code files the commits added that no concept covers, by their paths now, sorted. */
  readonly newFiles: readonly string[];
  /** How many more such files there are, all of them in areas other than the one asked for. */
  readonly newFilesInOtherAreas: number;
};

/** How a `tmb index` ended: the last line of `--json`. One that failed or was stopped compared nothing, so it lists and counts nothing. */
export type IndexOutcome = {
  readonly event: "outcome";
  /** `done` also when it lists outdated entries; `stopped` after SIGINT or SIGTERM. */
  readonly state: "done" | "failed" | "stopped";
  /** Why it failed, in one line; null unless `state` is `failed`. */
  readonly reason: string | null;
} & OutdatedEntries;

/** One line of `tmb index --json`, in the order they come. The outcome is the last; a stream that ends without one is a crash. */
export type IndexLine = { readonly event: "step"; readonly step: "building" } | IndexOutcome;

/** What is asked: `commits` is one commit or `<old>..<new>`, and `area` an area's name. */
export type OutdatedQuery = { readonly commits?: string | undefined; readonly area?: string | undefined };

/** The entries of the graph of `repo` that are outdated, as the graph stands; null when it has no base layer yet. */
export function outdatedEntries(projectDir: string, repo: Repo, { commits, area }: OutdatedQuery): OutdatedEntries | null {
  return readBaseGraph(projectDir, repo, (db, tip) => {
    const areas = listAreas(db);
    const scope = area === undefined ? { area: () => true, concept: () => true, file: () => true } : scopeOf(db, areas, area);
    const flags = knowledgeFlags(db);
    const markedAreas = new Set([...flags.areas.broken, ...flags.areas.review]);
    const markedConcepts = new Set(flags.brokenConcepts);
    const concepts = listConcepts(db);

    const compared = commits === undefined ? null : comparedCommits(repo.dir, commits, tip);
    const change = compared === null ? null : new CommitChange(repo.dir, compared, tip);
    const areaEntry = (each: Area) => (change === null || !markedAreas.has(each.name) ? null : outdatedArea(db, each, change));
    const symbolsAt = symbolReader(db);
    const conceptEntry = (each: Concept) => (change === null ? null : outdatedConcept(each, markedConcepts.has(each.name), change, symbolsAt));

    const judged = [
      ...areas.map((each) => ({ kind: "area" as const, isMarked: markedAreas.has(each.name), isAsked: scope.area(each), entry: areaEntry(each) })),
      ...concepts.map((each) => ({ kind: "concept" as const, isMarked: markedConcepts.has(each.name), isAsked: scope.concept(each), entry: conceptEntry(each) })),
    ];
    const newFiles = change === null ? [] : newFilesWithoutConcept(db, change.added);
    const askedFiles = newFiles.filter(scope.file);
    const listed = (kind: "area" | "concept") => judged.flatMap((each) => (each.kind === kind && each.isAsked && each.entry !== null ? [each.entry] : []));
    return {
      compared,
      areas: listed("area"),
      concepts: listed("concept"),
      inOtherAreas: judged.filter((each) => !each.isAsked && each.entry !== null).length,
      outdatedBefore: judged.filter((each) => each.isAsked && each.isMarked && each.entry === null).length,
      newFiles: askedFiles,
      newFilesInOtherAreas: newFiles.length - askedFiles.length,
    };
  });
}

/** The two commits a listing of `commits` compares, refused as that listing is, `area` included; null when the graph has no base layer yet. */
export function namedCommits(projectDir: string, repo: Repo, { commits, area }: { readonly commits: string; readonly area: string | undefined }): ComparedCommits | null {
  return readBaseGraph(projectDir, repo, (db, tip) => {
    if (area !== undefined) requireArea(listAreas(db), area);
    return comparedCommits(repo.dir, commits, tip);
  });
}

/** What `read` makes of a repo's graph and the base commit it holds; null when it has no base layer yet. */
export function readBaseGraph<T>(projectDir: string, repo: Repo, read: (db: GraphDatabase, tip: string) => T): T | null {
  if (!existsSync(graphDbPath(projectDir, repo.name))) return null;
  const db = openGraphDbReadOnly(projectDir, repo.name);
  try {
    const layer = layerRow(db, BASE_LAYER);
    return layer === null ? null : read(db, layer.commit_sha);
  } finally {
    db.close();
  }
}

function requireArea(areas: readonly Area[], named: string): void {
  const names = areas.map(({ name }) => name);
  if (!names.includes(named)) throw new HandlerError("not_found", `no area ${JSON.stringify(named)} in the code graph; its areas are ${names.join(", ")}`);
}

/** The areas the project's planner wrote: the built-in area of the tests is in every graph, and no planner has it as theirs. */
export const writtenAreas = (areas: readonly Area[]): Area[] => areas.filter(({ builtin }) => !builtin);

/** What belongs to the area `named` and those nested in it; a built-in area, and a concept or a file that is in no written area, belong to every one, so that they are never lost. */
function scopeOf(db: GraphDatabase, areas: readonly Area[], named: string): { area: (area: Area) => boolean; concept: (concept: Concept) => boolean; file: (path: string) => boolean } {
  requireArea(areas, named);
  const parentOf = new Map(areas.map(({ name, parent }) => [name, parent]));
  const isWithin = (name: string | null): boolean => name !== null && (name === named || isWithin(parentOf.get(name) ?? null));
  const isInside = symbolAreaFilter(db, BASE_LAYER, { area: named })!;
  const written = writtenAreas(areas).map(({ name }) => name);
  // Null with no area to skip, when everything is in none.
  const isInNone = symbolAreaFilter(db, BASE_LAYER, { skip: written }) ?? (() => true);
  return { area: ({ name, builtin }) => builtin || isWithin(name), concept: ({ anchors }) => anchors.some(isInside) || anchors.every(isInNone), file: fileScope(db, named, written) };
}

/** The commits `named` stands for, whose newer end must be on the base branch at `tip`. A range is read from where its two ends part, so that only commits of the newer end count. */
function comparedCommits(repoDir: string, named: string, tip: string): ComparedCommits {
  const commitOf = (name: string): string => {
    const commit = resolveCommit(repoDir, name);
    if (commit === null) throw new HandlerError("not_found", `git knows no commit ${JSON.stringify(name)} in this repo`);
    return commit;
  };
  const range = /^(.+?)\.\.(.+)$/.exec(named);
  const [old, to] = range === null ? [null, commitOf(named)] : [commitOf(range[1]!), commitOf(range[2]!)];
  if (!runGit(repoDir, ["merge-base", "--is-ancestor", to, tip]).ok) {
    throw new HandlerError("refused", `the commit ${JSON.stringify(range?.[2] ?? named)} is not on the base branch as the code graph holds it, at ${tip.slice(0, 12)}`);
  }
  if (old === null) return { from: resolveCommit(repoDir, `${to}^1`), to };
  const parted = runGit(repoDir, ["merge-base", old, to]);
  if (!parted.ok) throw new HandlerError("refused", `the two commits of ${JSON.stringify(named)} share no history`);
  return { from: parted.stdout.split("\n")[0]!, to };
}

/** An area the graph marks, when the commits added, deleted or renamed a file its patterns cover, or touched the file of a symbol it places that is gone. */
function outdatedArea(db: GraphDatabase, { name, statusReason, symbols }: Area, change: CommitChange): OutdatedEntry | null {
  // No symbol has the empty name, so only the areas whose patterns hold the file match.
  const isInside = symbolAreaFilter(db, BASE_LAYER, { area: name })!;
  const covered = change.cameOrWent.filter((path) => isInside({ path, qualifiedName: "" }));
  const placed = symbols.filter(({ path, present }) => !present && change.touched.has(path)).map(({ path }) => path);
  return entryOf(name, [statusReason ?? "marked outdated"], [...covered, ...placed]);
}

/** A concept the graph marks for what the commits touched, or one whose code they changed. A text written again since is listed too: its writer may have seen only a later change. */
function outdatedConcept(concept: Concept, isMarked: boolean, change: CommitChange, symbolsAt: SymbolReader): OutdatedEntry | null {
  const inPlace = concept.anchors.flatMap((anchor) => {
    const file = anchor.present ? change.inPlace(anchor.path) : undefined;
    if (file === undefined) return [];
    if (anchor.qualifiedName === "") return [{ at: anchor.path, file: file.path }];
    const isChanged = symbolsAt(anchor.path).some((symbol) => symbol.qualifiedName === anchor.qualifiedName && file.lines.some((lines) => overlaps(symbol, lines)));
    return isChanged ? [{ at: `${anchor.path}#${anchor.qualifiedName}`, file: file.path }] : [];
  });
  const gone = isMarked ? goneFiles(concept).filter((path) => change.touched.has(path)) : [];
  const places = inPlace.length === 0 ? [] : [`changed in place: ${inPlace.map(({ at }) => at).join(", ")}`];
  const isWrittenSince = inPlace.every(({ file }) => isWrittenAfter(concept.updatedAt, change.lastTouchedAt(file)));
  const advice = isWrittenSince ? `written again since, at ${minute(Date.parse(concept.updatedAt))}: check that it covers this change` : "its text may still be true";
  const reasons = isMarked ? [concept.statusReason ?? "marked outdated", ...places] : places.map((text) => `${text}; ${advice}`);
  return entryOf(concept.name, reasons, [...gone, ...inPlace.map(({ file }) => file)]);
}

const entryOf = (name: string, reasons: readonly string[], files: readonly string[]): OutdatedEntry | null => (files.length === 0 ? null : { name, reason: reasons.join("; "), files: [...new Set(files)].sort() });

/** The files of what a broken concept names that is gone: its anchors, and its design page when the graph's reason says that one is. */
function goneFiles({ anchors, designPage, statusReason }: Concept): string[] {
  const page = designPage !== null && statusReason?.includes("design page gone") ? [designPage.split("#", 1)[0]!] : [];
  return [...anchors.filter(({ present }) => !present).map(({ path }) => path), ...page];
}

const SECOND_MS = 1000;
/** Whether a text was written after a commit. git keeps whole seconds, so a text of the commit's own second may be older and counts as not after it. */
const isWrittenAfter = (written: string, committed: number): boolean => Math.floor(Date.parse(written) / SECOND_MS) > committed / SECOND_MS;

type SymbolReader = (path: string) => ReturnType<typeof symbolsInFile>;

/** Reads the symbols of a file once, however many concepts are anchored in it. */
function symbolReader(db: GraphDatabase): SymbolReader {
  const read = new Map<string, ReturnType<typeof symbolsInFile>>();
  return (path) => {
    const symbols = read.get(path) ?? symbolsInFile(db, BASE_LAYER, path);
    read.set(path, symbols);
    return symbols;
  };
}

/** Lines of a file, first and last; what stands between two lines, where others were deleted, is the half line between them. */
export type Lines = { readonly from: number; readonly to: number };

const overlaps = ({ startLine, endLine }: { startLine: number | null; endLine: number | null }, { from, to }: Lines): boolean => startLine !== null && startLine <= to && (endLine ?? startLine) >= from;

/** One hunk of a diff without context: `oldCount` lines from `oldStart` became `newCount` lines from `newStart`; with a count of 0 its start is the line before. */
export type Hunk = { readonly oldStart: number; readonly oldCount: number; readonly newStart: number; readonly newCount: number };

const newLinesOf = ({ newStart, newCount }: Hunk): Lines => (newCount === 0 ? { from: newStart + 0.5, to: newStart + 0.5 } : { from: newStart, to: newStart + newCount - 1 });

/** Where `lines` stand once `hunks`, in their order, were applied. A line a hunk replaced is taken to stand as far into its new lines as it stood in the old ones. */
export function carriedForward(lines: Lines, hunks: readonly Hunk[]): Lines[] {
  if (!Number.isInteger(lines.from)) return carriedGap(Math.floor(lines.from), hunks);
  const carried: Lines[] = [];
  let next = lines.from;
  let shift = 0;
  for (const hunk of hunks) {
    const first = hunk.oldCount === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    const last = first + hunk.oldCount - 1;
    if (first > lines.to) break;
    if (last >= next) {
      if (next < first) carried.push({ from: next + shift, to: first - 1 + shift });
      if (hunk.oldCount > 0) {
        const now = newLinesOf(hunk);
        const at = (line: number) => Math.min(now.from + line - first, now.to);
        carried.push({ from: at(Math.max(next, first)), to: at(Math.min(lines.to, last)) });
      }
      next = last + 1;
    }
    shift += hunk.newCount - hunk.oldCount;
  }
  if (next <= lines.to) carried.push({ from: next + shift, to: lines.to + shift });
  return carried;
}

/** Where the gap after the line `before` stands now: beside whichever of its two lines is still there. */
function carriedGap(before: number, hunks: readonly Hunk[]): Lines[] {
  // Nothing encloses what stood before a file's first line.
  if (before === 0) return [];
  const isKept = (line: number) => !hunks.some(({ oldStart, oldCount }) => line >= oldStart && line < oldStart + oldCount);
  for (const [line, toGap] of [[before, 0.5], [before + 1, -0.5]] as const) {
    if (isKept(line)) return carriedForward({ from: line, to: line }, hunks).map(({ from }) => ({ from: from + toGap, to: from + toGap }));
  }
  return carriedForward({ from: before, to: before }, hunks);
}

/** A file two commits differ in, at its path in the newer one, or in the older one when it was deleted; `from` is the path a rename took it from. */
type ChangedFile = { readonly status: string; readonly path: string; readonly from: string | null; readonly hunks: readonly Hunk[] };

/** A file as the commits changed it: its path at their newer end, and the changed lines as they stand at the base branch's tip. */
type ChangedInPlace = { readonly path: string; readonly lines: readonly Lines[] };

/** What the compared commits changed, with its lines as they stand at the tip the graph was built from. */
class CommitChange {
  /** Every path the commits touched, a rename's old one among them. */
  readonly touched: ReadonlySet<string>;
  /** The paths of files added, deleted or renamed. */
  readonly cameOrWent: readonly string[];
  /** The files added, at their paths at the tip; one deleted since keeps the path it had. */
  readonly added: readonly string[];
  private readonly changed: ReadonlyMap<string, ChangedInPlace>;
  private readonly touchedAt = new Map<string, number>();

  constructor(
    private readonly repoDir: string,
    private readonly compared: ComparedCommits,
    tip: string,
  ) {
    const files = changedFiles(repoDir, compared.from ?? emptyTree(repoDir), compared.to);
    const pathsOf = ({ path, from }: ChangedFile) => (from === null ? [path] : [from, path]);
    this.touched = new Set(files.flatMap(pathsOf));
    this.cameOrWent = files.filter(({ status }) => "ADRC".includes(status)).flatMap(pathsOf);
    const later = new Map((compared.to === tip ? [] : changedFiles(repoDir, compared.to, tip)).map((file) => [file.from ?? file.path, file]));
    const pathAtTip = (path: string) => later.get(path)?.path ?? path;
    this.added = files.filter(({ status }) => status === "A").map(({ path }) => pathAtTip(path));
    this.changed = new Map(
      files
        // A file only renamed holds the lines it held.
        .filter(({ status, hunks }) => status !== "D" && (status !== "R" || hunks.length > 0))
        .map(({ path, hunks }) => {
          const since = later.get(path)?.hunks ?? [];
          return [pathAtTip(path), { path, lines: hunks.map(newLinesOf).flatMap((lines) => carriedForward(lines, since)) }];
        }),
    );
  }

  /** What the commits changed of the file at `path` at the tip; undefined when nothing. */
  inPlace(path: string): ChangedInPlace | undefined {
    return this.changed.get(path);
  }

  /** When the last of the commits that touched `path` was made, in milliseconds. A merge counts as one commit, made when it was merged. */
  lastTouchedAt(path: string): number {
    const known = this.touchedAt.get(path);
    if (known !== undefined) return known;
    const { from, to } = this.compared;
    const made = gitOut(this.repoDir, ["log", "-1", "--first-parent", "--format=%ct", ...(from === null ? [to] : [`${from}..${to}`]), "--", `:(literal)${path}`]);
    // With no such commit, as when a merge dropped the change, no text counts as written after it.
    const at = made === "" ? Infinity : Number(made) * SECOND_MS;
    this.touchedAt.set(path, at);
    return at;
  }
}

/** What git writes; paths are relative to `repoDir`, as the graph holds them. */
function gitOut(repoDir: string, args: readonly string[]): string {
  const result = runGit(repoDir, args, undefined, { maxOutputBytes: Infinity });
  if (!result.ok) throw new HandlerError("refused", `git could not compare the commits: ${gitFailure(result)}`);
  return result.stdout;
}

const emptyTree = (repoDir: string): string => {
  const result = runGit(repoDir, ["hash-object", "-t", "tree", "--stdin"], undefined, { input: "" });
  if (!result.ok) throw new HandlerError("refused", `git could not name the empty tree: ${gitFailure(result)}`);
  return result.stdout;
};

function changedFiles(repoDir: string, from: string, to: string): ChangedFile[] {
  const hunks = hunksByPath(gitOut(repoDir, ["-c", "core.quotePath=false", "diff", "-U0", "--inter-hunk-context=0", "-M", "--relative", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", from, to, "--"]));
  const fields = gitOut(repoDir, ["diff", "--name-status", "-M", "-z", "--relative", from, to, "--"]).split("\0");
  const files: ChangedFile[] = [];
  for (let at = 0; at + 1 < fields.length; ) {
    // A rename's status carries how alike the two files are, as in R087.
    const status = fields[at]![0]!;
    const isMoved = status === "R" || status === "C";
    const path = fields[at + (isMoved ? 2 : 1)]!;
    files.push({ status, path, from: isMoved ? fields[at + 1]! : null, hunks: hunks.get(path) ?? [] });
    at += isMoved ? 3 : 2;
  }
  return files;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The hunks of each file of a diff without context, by its path in the newer commit; a deleted file has none here. */
function hunksByPath(diff: string): Map<string, Hunk[]> {
  const lines = diff.split("\n");
  const byPath = new Map<string, Hunk[]>();
  let path: string | null = null;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.startsWith("+++ ")) {
      path = newPathOf(line.slice("+++ ".length));
      continue;
    }
    const header = HUNK_HEADER.exec(line);
    if (header === null) continue;
    const [oldStart, oldCount, newStart, newCount] = header.slice(1).map((text) => (text === undefined ? 1 : Number(text))) as [number, number, number, number];
    // The hunk's own lines are content, which may look like a header: step over them, "\ No newline" lines aside.
    for (let left = oldCount + newCount; left > 0; ) if (!lines[++at]!.startsWith("\\")) left--;
    if (path !== null) byPath.set(path, [...(byPath.get(path) ?? []), { oldStart, oldCount, newStart, newCount }]);
  }
  return byPath;
}

/** The path on a "+++ " line, which git quotes when it holds a special character and ends with a tab when it holds a space; null for a deleted file. */
function newPathOf(text: string): string | null {
  if (text === "/dev/null") return null;
  const path = text.startsWith('"') ? (JSON.parse(text) as string) : text.replace(/\t$/, "");
  return path.slice("b/".length);
}
