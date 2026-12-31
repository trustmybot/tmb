// Three of a close's reports: a changelog the commit left untouched and the Markdown files that
// still name a path the commit deleted or renamed, read from git alone, and the files outside the
// commit that call a symbol it changed or removed, read from the code graph. None refuses a close.
import { existsSync } from "node:fs";
import path from "node:path";
import type { Database } from "bun:sqlite";
import { gitFailure, runGit, runningName } from "../../platform/index.ts";
import { isDocsFile, lacksBaseGraph, noGraph, openView, repoOfRow } from "../../workspace/index.ts";
import { BASE_LAYER, type CallerFile, callerFilesOf, graphDbPath, laneOf, layerRow, notReadNote, openGraphDbReadOnly, type SpanSymbol, symbolsInFile, testFilesOf } from "../../graph/index.ts";
import { CLOSED, MERGED, type Store, type Task } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { changesAtClose, CLOSE_READ_MAX_OUTPUT_BYTES } from "./changed-files.ts";
import { projectPrefix } from "./task-brief.ts";
import type { SymbolCallers } from "./graph-evidence.ts";
export type { SymbolCallers } from "./graph-evidence.ts";

/** The changelog a repo keeps, at its root; another name or place is not looked for. */
const CHANGELOG = "CHANGELOG.md";
/** How many doc-and-path pairs the stale-doc report lists; the rest are counted. */
export const STALE_DOCS_SHOWN = 20;
/** The Markdown files searched; files under node_modules never are. */
const MARKDOWN_PATHSPECS = ["*.md", "*.markdown", ":(exclude,glob)**/node_modules/**"];

/** A Markdown file at the task's commit that still names a path the commit deleted or renamed, both relative to the repo's top. */
export type StaleDoc = { doc: string; path: string };

/** Runs a git read in the worktree with room for a large diff. */
function gitRead(worktree: string, args: readonly string[]) {
  return runGit(worktree, args, undefined, { maxOutputBytes: CLOSE_READ_MAX_OUTPUT_BYTES });
}

function gitOut(worktree: string, args: readonly string[]): string {
  const result = gitRead(worktree, args);
  if (!result.ok) throw new HandlerError("refused", `git could not read the worktree ${worktree}: ${gitFailure(result)}`);
  return result.stdout;
}

function nulSeparated(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/** Every path the commit changed, relative to the repo's top, both sides of a rename included. */
function changedPaths(worktree: string, base: string, head: string): string[] {
  return changesAtClose(worktree, base, head).map(({ file }) => file);
}

/** The repo whose code graph says which of a close's files are tests: `repo` null for the project folder's own graph. */
export type TestGraph = { projectDir: string; repo: string | null };

/**
 * The paths, relative to the project, that are test files by the repo's code graph: its "tests" area,
 * the built-in test rule with the area's patterns. With no graph for the repo, or one that cannot be
 * read, the built-in rule alone: a close never fails on what only informs its reports. The graph is
 * opened read-only, so a close neither upgrades an older graph nor waits long on another's lock;
 * a graph of another schema version answers by the built-in rule until an ordinary read upgrades it.
 */
export function testFilesAtClose(graph: TestGraph, paths: readonly string[]): Set<string> {
  const byRule = () => new Set(paths.filter((file) => laneOf(file) === "test"));
  try {
    if (!existsSync(graphDbPath(graph.projectDir, graph.repo))) return byRule();
    const db = openGraphDbReadOnly(graph.projectDir, graph.repo);
    try {
      return testFilesOf(db, paths);
    } finally {
      db.close();
    }
  } catch {
    return byRule();
  }
}

/**
 * True when a code task's commit changes a file that is neither docs nor a test, in a repo with a
 * CHANGELOG.md at its root at that commit, and leaves that changelog untouched.
 */
export function changelogUntouched(task: Task, base: string, head: string, repoDir: string, graph: TestGraph): boolean {
  if (task.kind !== "code") return false;
  const worktree = task.worktree!;
  if (!gitRead(worktree, ["cat-file", "-e", `${head}:${CHANGELOG}`]).ok) return false;
  const touched = changedPaths(worktree, base, head);
  if (touched.includes(CHANGELOG)) return false;
  const prefix = projectPrefix(repoDir);
  // The test convention is the code graph's, on paths relative to the project.
  const ofProject = (file: string) => (prefix === "" ? file : path.posix.relative(prefix, file));
  const tests = testFilesAtClose(graph, touched.map(ofProject));
  return touched.some((file) => !isDocsFile(file) && !tests.has(ofProject(file)));
}

/** The old side of each path the commit deleted or renamed. */
function deletedOrRenamed(worktree: string, base: string, head: string): string[] {
  return changesAtClose(worktree, base, head).filter(({ isDeleted }) => isDeleted).map(({ file }) => file);
}

/** The Markdown files at `head` holding `text`, relative to the repo's top. */
function markdownNaming(worktree: string, head: string, text: string): string[] {
  const result = gitRead(worktree, ["grep", "-F", "-l", "-z", "-e", text, head, "--", ...MARKDOWN_PATHSPECS]);
  // git grep exits 1 when nothing matches.
  if (!result.ok && result.status === 1) return [];
  if (!result.ok) throw new HandlerError("refused", `git could not search the worktree ${worktree}: ${gitFailure(result)}`);
  // Searching a commit names each file as "<commit>:<path>".
  return nulSeparated(result.stdout).map((hit) => hit.slice(head.length + 1));
}

/** Each Markdown file the commit did not change that still names a path the commit deleted or renamed. */
export function staleDocs(task: Task, base: string, head: string): StaleDoc[] {
  const worktree = task.worktree!;
  const gone = deletedOrRenamed(worktree, base, head);
  if (gone.length === 0) return [];
  const changed = new Set(changedPaths(worktree, base, head));
  return gone.flatMap((old) => markdownNaming(worktree, head, old).filter((doc) => !changed.has(doc)).map((doc) => ({ doc, path: old })));
}

/** The close's lines for the two reports above; none when there is nothing to say. */
export function closeReportNotes(changelog: boolean, stale: readonly StaleDoc[]): string[] {
  const notes: string[] = [];
  if (changelog) notes.push(`The commit changed code but not ${CHANGELOG} at the repo's root, so the changelog was not updated.`);
  if (stale.length > 0) {
    const shown = stale.slice(0, STALE_DOCS_SHOWN).map((pair) => `${pair.doc} names ${pair.path}`);
    const more = stale.length > STALE_DOCS_SHOWN ? `, and ${stale.length - STALE_DOCS_SHOWN} more` : "";
    notes.push(`Markdown files the commit did not change still name a path it deleted or renamed: ${shown.join("; ")}${more}.`);
  }
  return notes;
}

/** How many changed symbols the callers report lists; the notes count the rest. */
export const CALLER_SYMBOLS_SHOWN = 20;
/** How many caller files each listed symbol shows; `moreCallers` counts the rest. */
export const CALLER_FILES_SHOWN = 5;

/**
 * What the code graph says about the callers of the commit's changed symbols: each symbol with an
 * outside caller, or null when the graph could not tell, with why. `unread` names the changed files
 * in a language the graph does not read. Only portable diagnostics belong in `impactGaps`.
 */
export type CallersReport = { callers: SymbolCallers[] | null; why: string | null; unread: string[]; gaps?: string[]; impactGaps?: string[] };

/** A run of lines a change touched at the head; a pure deletion is the half line between the two lines it sat between. */
type Touch = { from: number; to: number };

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** git's path on a "+++ " line: quoted when it holds a special character, and "/dev/null" for a deleted file. */
function diffPath(text: string): string | null {
  if (text === "/dev/null") return null;
  const unquoted = text.startsWith('"') ? (JSON.parse(text) as string) : text;
  return unquoted.slice("b/".length);
}

/** The lines each file's change touches at the head, from git's hunks with no context. */
function touchedLines(worktree: string, base: string, head: string): Map<string, Touch[]> {
  const lines = gitOut(worktree, ["-c", "core.quotePath=false", "diff", "-U0", "--no-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, head]).split("\n");
  const touched = new Map<string, Touch[]>();
  let file: string | null = null;
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.startsWith("+++ ")) {
      file = diffPath(line.slice("+++ ".length));
      continue;
    }
    const hunk = HUNK.exec(line);
    if (hunk === null) continue;
    const removed = hunk[1] === undefined ? 1 : Number(hunk[1]);
    const start = Number(hunk[2]);
    const added = hunk[3] === undefined ? 1 : Number(hunk[3]);
    // The hunk's own lines are content, which may look like a header: step over them.
    at += removed + added;
    if (file === null) continue;
    const touch = added === 0 ? { from: start + 0.5, to: start + 0.5 } : { from: start, to: start + added - 1 };
    touched.set(file, [...(touched.get(file) ?? []), touch]);
  }
  return touched;
}

function spanTouched(symbol: SpanSymbol, touches: readonly Touch[]): boolean {
  if (symbol.startLine === null) return false;
  const end = symbol.endLine ?? symbol.startLine;
  return touches.some((touch) => symbol.startLine! <= touch.to && end >= touch.from);
}

/** The graph a removed symbol is looked up in: the task's live feature branch at its tip, else the base branch. */
function baseSide(store: Store, task: Task): { feature: string } | null {
  const feature = task.featureId === null ? null : store.getFeature(task.featureId);
  return feature === null || feature.state === MERGED || feature.state === CLOSED ? null : { feature: feature.name };
}

/** The symbols of one file with a caller outside `outside`, in their order, each with its first caller files; one graph read for all of them. */
function withCallers(db: Database, layer: string, symbols: readonly SpanSymbol[], removed: boolean, outside: ReadonlySet<string>): SymbolCallers[] {
  const callersOf = callerFilesOf(db, layer, symbols.map((symbol) => symbol.id), outside);
  return symbols.flatMap((symbol) => {
    const callers = callersOf.get(symbol.id) ?? [];
    if (callers.length === 0) return [];
    return [
      {
        symbol: symbol.qualifiedName,
        kind: symbol.kind,
        path: symbol.path,
        removed,
        callers: callers.slice(0, CALLER_FILES_SHOWN),
        moreCallers: Math.max(0, callers.length - CALLER_FILES_SHOWN),
      },
    ];
  });
}

/**
 * How long a close waits for the callers report's graph read. A cold read can build layers for
 * minutes (trustmybot/tmb#439), and the report only informs the reviewer, so the close goes on.
 */
export const CALLERS_READ_BOUND_MS = 30_000;
/** The callers report's why when the read outlasts its bound. */
export const CALLERS_READ_TOO_LONG = "the graph took too long";
const STALE_GRAPH_GAP = "The code graph is stale for the integrated commit range. Read the affected files directly or refresh the graph.";

/**
 * The bound on the callers read, the opener of each graph view and the monotonic clock in
 * milliseconds (`performance.now` when left out), each of which a test may replace.
 */
export type CallersReadOptions = {
  boundMs?: number;
  open?: typeof openView;
  now?: () => number;
  /** Require the graph's base layer to answer from the exact integration base. */
  requireBaseCommit?: boolean;
};

/**
 * `work`'s result, or `onTimeout()`'s once `ms` pass first. The timer is cleared when `work`
 * settles first. A promise cannot be cancelled: `work` keeps running after a timeout, and its late
 * result or error is dropped, never an unhandled rejection.
 */
export function withBound<T>(work: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms);
  });
  work.catch(() => {});
  return Promise.race([work, timedOut]).finally(() => clearTimeout(timer));
}

/**
 * The symbols a code task's commit changed or removed that a file the commit did not change calls
 * or imports, from the code graph at the task's commit. Changed: a named symbol at the commit whose
 * span the diff touches. Removed: one the file had at the base, on the task's feature branch or else
 * the base branch, that the file at the commit has no longer, by kind and qualified name. Never
 * throws: a graph that cannot answer, or does not within the bound, gives null callers and why.
 *
 * Two things hold the bound. The timer ends the wait while the read pauses. The deadline covers
 * what the timer cannot: an opener that works past the bound without a pause resolves before the
 * timer's callback runs, so the read checks the clock itself. The limit stays cooperative: a parse
 * already running is not interrupted.
 */
export async function downstreamCallers(store: Store, task: Task, base: string, head: string, projectDir: string, options: CallersReadOptions = {}): Promise<CallersReport> {
  if (task.kind !== "code") return { callers: [], why: null, unread: [] };
  const boundMs = options.boundMs ?? CALLERS_READ_BOUND_MS;
  const now = options.now ?? (() => performance.now());
  const deadline = now() + boundMs;
  const read = { abandoned: false };
  const tooLate = () => read.abandoned || now() >= deadline;
  return withBound(readCallers(store, task, base, head, projectDir, options.open ?? openView, tooLate, options.requireBaseCommit === true), boundMs, () => {
    read.abandoned = true;
    return { callers: null, why: CALLERS_READ_TOO_LONG, unread: [] };
  });
}

/**
 * downstreamCallers' read. It asks `tooLate` before the first open, after each layer opens, between
 * files and before it accepts its result. Once too late, it opens no further view, a view that
 * opened late is closed by the finally blocks without being read, and the report is that the graph
 * took too long.
 */
async function readCallers(store: Store, task: Task, base: string, head: string, projectDir: string, open: typeof openView, tooLate: () => boolean, requireBaseCommit: boolean): Promise<CallersReport> {
  const abandoned: CallersReport = { callers: null, why: CALLERS_READ_TOO_LONG, unread: [] };
  try {
    const repo = repoOfRow(store, projectDir, task);
    if (lacksBaseGraph(projectDir, repo.name)) {
      return {
        callers: null, why: noGraph(projectDir, repo.name).message, unread: [],
        impactGaps: ["The base code graph is missing. Read the affected files directly until the graph is built."],
      };
    }
    const worktree = task.worktree!;
    const changed = changedPaths(worktree, base, head);
    const touched = touchedLines(worktree, base, head);
    const outside = new Set(changed);
    // Preparing the diff may already have used the budget.
    if (tooLate()) return abandoned;
    const atHead = await open(projectDir, store, { taskId: task.id });
    try {
      if (tooLate()) return abandoned;
      if (atHead.freshness.task?.commit !== head) {
        return {
          callers: null, why: atHead.freshness.newerReader ?? `the task's graph does not match the checked commit ${head}`,
          unread: [], impactGaps: [STALE_GRAPH_GAP],
        };
      }
      const feature = baseSide(store, task);
      const atBase = feature === null ? null : await open(projectDir, store, feature);
      try {
        if (tooLate()) return abandoned;
        const baseDb = atBase?.db ?? atHead.db;
        const baseLayer = atBase?.layer ?? BASE_LAYER;
        const found: SymbolCallers[] = [];
        const unread: string[] = [];
        let stopped = false;
        let mismatch: string | null = null;
        const readAll = () => {
          if (requireBaseCommit && layerRow(baseDb, baseLayer)?.commit_sha !== base) {
            mismatch = atBase?.freshness.newerReader ?? `the graph does not match the integration base ${base}`;
            return;
          }
          if (layerRow(atHead.db, atHead.layer)?.commit_sha !== head) {
            mismatch = `the task's graph does not match the checked commit ${head}`;
            return;
          }
          for (const file of changed) {
            if (tooLate()) {
              stopped = true;
              return;
            }
            const unreadFile = notReadNote(atHead.db, atHead.layer, file).unreadFile;
            if (unreadFile !== undefined) {
              unread.push(`${file} (${unreadFile.language})`);
              continue;
            }
            const now = symbolsInFile(atHead.db, atHead.layer, file);
            const touches = touched.get(file) ?? [];
            found.push(...withCallers(atHead.db, atHead.layer, now.filter((candidate) => spanTouched(candidate, touches)), false, outside));
            const kept = new Set(now.map((symbol) => `${symbol.kind}\0${symbol.qualifiedName}`));
            const gone = symbolsInFile(baseDb, baseLayer, file).filter((symbol) => !kept.has(`${symbol.kind}\0${symbol.qualifiedName}`));
            found.push(...withCallers(baseDb, baseLayer, gone, true, outside));
          }
        };
        // One transaction per graph file connection, so each read sees one build of each layer.
        if (atBase === null) atHead.db.transaction(readAll).deferred();
        else atBase.db.transaction(() => atHead.db.transaction(readAll).deferred()).deferred();
        if (stopped || tooLate()) return abandoned;
        if (mismatch !== null) return { callers: null, why: mismatch, unread: [], impactGaps: [STALE_GRAPH_GAP] };
        if (found.length === 0 && unread.length > 0) {
          return {
            callers: null, why: `the code graph does not read the language of ${unread.join(", ")}`, unread,
            impactGaps: ["The code graph cannot read some changed files. Read those files directly."],
          };
        }
        const layers = requireBaseCommit ? [atHead.freshness, atBase?.freshness] : [];
        const diagnostics = layers.map((layer) => ({
          warning: layer?.warning,
          unread: layer?.statementsNotRead ? [`The graph left ${layer.statementsNotRead} statements unread`] : [],
        }));
        const gaps = [...new Set(diagnostics.flatMap(({ warning, unread }) => warning ? [warning, ...unread] : unread))];
        const impactGaps = [...new Set(diagnostics.flatMap(({ warning, unread }) =>
          warning ? ["The code graph is incomplete. Read the affected files directly for any missing coverage.", ...unread] : unread,
        ))];
        return { callers: found, why: null, unread, ...(gaps.length === 0 ? {} : { gaps, impactGaps }) };
      } finally {
        atBase?.db.close();
      }
    } finally {
      atHead.db.close();
    }
  } catch (error) {
    return { callers: null, why: `the code graph could not be read: ${error instanceof Error ? error.message : String(error)}`, unread: [] };
  }
}

function callerText(caller: CallerFile): string {
  return caller.tests.length === 0 ? caller.path : `${caller.path} (tested by ${caller.tests.join(", ")})`;
}

/** The close's line for the callers report: what it found, or that it could not tell and why; none when nothing calls the changes. */
export function callersNotes(report: CallersReport): string[] {
  if (report.callers === null) return [`The close could not tell which files outside the commit call the symbols it changed or removed: ${report.why}.`];
  const notes: string[] = [];
  if (report.callers.length > 0) {
    const shown = report.callers.slice(0, CALLER_SYMBOLS_SHOWN).map((entry) => {
      const more = entry.moreCallers > 0 ? `, and ${entry.moreCallers} more ${entry.moreCallers === 1 ? "file" : "files"}` : "";
      return `${entry.path}#${entry.symbol}${entry.removed ? " (removed)" : ""}, called from ${entry.callers.map(callerText).join(", ")}${more}`;
    });
    const rest = report.callers.length - CALLER_SYMBOLS_SHOWN;
    const more = rest > 0 ? `; and ${rest} more ${rest === 1 ? "symbol" : "symbols"}` : "";
    notes.push(
      `Files the commit did not change call symbols it changed or removed. The code graph cannot prove that a caller breaks, so the reviewer judges each: ${shown.join("; ")}${more}.`,
    );
  }
  notes.push(...(report.gaps ?? []));
  if (report.unread.length > 0) notes.push(`The code graph does not read the language of ${report.unread.join(", ")}, so their callers are not listed.`);
  return notes;
}
