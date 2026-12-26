// Where a repo's code graph is incomplete because a language's tool is missing or could not run.
// Read from what the graph stores (its layer's notes and its files table), so a session start and a
// graph read start no language tool's process; `tmb doctor`, which may, also gives the tools found now.
import type { Database } from "bun:sqlite";
import path from "node:path";
import { runningName } from "../platform/index.ts";
import { BASE_LAYER, type CopyPlaces, isLeftToNewerReader, languageNamed, hasJsRuntime, layerNoteParts, installsOff, layerRow, machinePlaces, openGraphDbReadOnly, type ToolRow, TYPE_BASED } from "../graph/index.ts";
import { graphProblem, readFault } from "./graph-unusable.ts";
import type { Store } from "../record/index.ts";
import { failureOf, isBuilding, minute, RETRY_AFTER_MS } from "./graph-tools-state.ts";
import { baseBranchHasCommit, lacksBaseGraph, missingGraphLine } from "./missing-graph.ts";
import { repoOfRow, workingRepos, workspaceRepos } from "./repos.ts";

/** A language is warned about only when it holds at least this share of its repo's code files. */
export const TOOL_WARNING_SHARE = 0.05;

export type ToolGap = {
  /** Null when the note names no language tmb can tell; `note` then says what the graph was built without. */
  language: string | null;
  /** The language's code files in the layer. */
  files: number;
  why: "missing" | "could not run";
  /** The note part as the layer stores it; empty for a tool that went missing after the build. */
  note: string;
  /** The tool was missing at the build and is found now, so only the rebuild is left. */
  installedSince: boolean;
  /** The tool is missing now although the graph was built with it, so the next build does without. */
  missingSinceBuild: boolean;
};

/** The gaps of the languages that share one tool and one reason, as the one line that names them all. */
export type JoinedGap = Omit<ToolGap, "language"> & { /** Empty when the note names none. */ languages: string[] };

export type LayerGaps = {
  /** The gaps to warn about. */
  counted: ToolGap[];
  /** Those of languages under TOOL_WARNING_SHARE: listed as information only. */
  small: ToolGap[];
  /** The layer is left to a newer reader, so this build does not rebuild it. */
  newer: boolean;
};

/** A part of a layer's note that says a language was built without its tool. */
const WITHOUT_TOOL = /\b(?:cannot run|failed) \(/;
/**
 * The same part with the languages it speaks of at its head, as code-graph writes it. A ";" inside brackets,
 * as in Python's "ty (no Pyrefly or ty found; uv is found at ...)", does not end the part.
 */
const NAMED_PART = /^([^:;]+): (?:\([^()]*\)|[^;()])*?\b(?:cannot run|failed) \(/;
const MISSING_TOOL = /\bis missing\b|holds no |installs are off|has no release|was not installed/;
/** code-graph's words for a build that found no runtime for the TypeScript compiler. */
const NO_RUNTIME = /no `node` or `bun` on PATH/;

type Shares = { total: number; files: ReadonlyMap<string, number> };

/** The layer's code files, in all and per language. */
function codeFiles(db: Database, layer: string): Shares {
  const rows = db.query("SELECT lang, count(*) AS n FROM files WHERE layer = ? AND language_type = 'programming' GROUP BY lang").all(layer) as { lang: string | null; n: number }[];
  return { total: rows.reduce((sum, row) => sum + row.n, 0), files: new Map(rows.flatMap((row) => (row.lang === null ? [] : [[row.lang, row.n]]))) };
}

/** Whether the languages together hold less than TOOL_WARNING_SHARE of the code. */
const isSmall = (shares: Shares, languages: readonly string[]): boolean =>
  shares.total > 0 && languages.reduce((sum, language) => sum + (shares.files.get(language) ?? 0), 0) / shares.total < TOOL_WARNING_SHARE;

/** What the languages of one tool have in common; a language with no tool stands alone. */
const toolOf = (language: string): string => languageNamed(language)?.tool?.name ?? language;

/** Equal for two gaps that are one line: the same tool, missed for the same reason. */
const lineKey = (gap: ToolGap): string =>
  JSON.stringify([gap.language === null ? gap.note : toolOf(gap.language), gap.why, gap.installedSince, gap.missingSinceBuild, gap.note.slice(gap.note.indexOf(": ") + 1)]);

/** The gaps as the lines to say: one for the languages that share a tool and a reason, their files added up. */
export function joinGaps(gaps: readonly ToolGap[]): JoinedGap[] {
  const lines = new Map<string, JoinedGap>();
  for (const gap of gaps) {
    const { language, ...rest } = gap;
    const line = lines.get(lineKey(gap));
    if (line === undefined) lines.set(lineKey(gap), { ...rest, languages: language === null ? [] : [language] });
    else {
      line.languages.push(language!);
      line.files += rest.files;
    }
  }
  return [...lines.values()];
}

/** "a", "a and b" or "a, b and c". */
export const languageList = (languages: readonly string[]): string =>
  languages.length < 2 ? languages.join("") : `${languages.slice(0, -1).join(", ")} and ${languages.at(-1)}`;

/** The languages a note part names at its head; null when the head is anything but languages tmb reads. */
function headLanguages(head: string): string[] | null {
  const names = head.split(", ");
  return names.every((name) => languageNamed(name) !== null) ? names : null;
}

/** The parts of a layer's note column but those that speak only of languages under TOOL_WARNING_SHARE. */
function countedParts(db: Database, layer: string, column: string | null): string[] {
  const parts = layerNoteParts(column);
  if (parts.length === 0) return parts;
  const shares = codeFiles(db, layer);
  return parts.filter((part) => {
    const languages = headLanguages(part.slice(0, Math.max(0, part.indexOf(": "))));
    return languages === null || !isSmall(shares, languages);
  });
}

/** A layer's note column as one line, without the parts of languages with too little code to name; null when nothing is left. */
export function noteOfCounted(db: Database, layer: string, column: string | null): string | null {
  return countedParts(db, layer, column).join("; ") || null;
}

/** As noteOfCounted, without the parts that are gaps either: what else the user can act on. */
export function otherNote(db: Database, layer: string, column: string | null): string | null {
  return countedParts(db, layer, column).filter((part) => !WITHOUT_TOOL.test(part)).join("; ") || null;
}

/**
 * The gaps of one layer. `rows` are the tools found now for the layer's languages (toolRows, which
 * starts their version commands): with them, a tool installed or removed since the build is told apart.
 */
export function layerGaps(db: Database, layer: string, rows: readonly ToolRow[] = []): LayerGaps {
  const row = layerRow(db, layer);
  const gaps: LayerGaps = { counted: [], small: [], newer: row !== null && isLeftToNewerReader(row) };
  if (row === null) return gaps;
  const parts = [...new Set([...layerNoteParts(row.strategy_note), ...layerNoteParts(row.actionable_note)])].filter((part) => WITHOUT_TOOL.test(part));
  if (parts.length === 0 && rows.length === 0) return gaps;
  const shares = codeFiles(db, layer);
  const found = new Map(rows.map((tool) => [tool.language, tool.whose]));
  const noted = new Set<string>();
  const named: ToolGap[] = [];
  const add = (language: string, gap: Omit<ToolGap, "language" | "files">) => {
    noted.add(language);
    named.push({ language, files: shares.files.get(language) ?? 0, ...gap });
  };
  for (const part of parts) {
    const head = NAMED_PART.exec(part);
    const languages = head === null ? null : headLanguages(head[1]!);
    // No runtime is a missing part of the tool: once one is there, only the rebuild is left.
    const noRuntime = NO_RUNTIME.test(part);
    const why = noRuntime || MISSING_TOOL.test(part) ? "missing" : "could not run";
    const runtimeSince = noRuntime && hasJsRuntime(machinePlaces());
    if (languages === null) {
      gaps.counted.push({ language: null, files: 0, why, note: part, installedSince: false, missingSinceBuild: false });
      continue;
    }
    for (const language of languages) {
      const whose = found.get(language);
      const installedSince = noRuntime ? runtimeSince && whose !== "missing" : why === "missing" && whose !== undefined && whose !== null && whose !== "missing";
      add(language, { why, note: part, installedSince, missingSinceBuild: false });
    }
  }
  // A layer built by name-based resolution by choice waits on no tool.
  if (row.strategy === TYPE_BASED) {
    for (const [language, whose] of found) {
      if (whose === "missing" && !noted.has(language) && shares.files.has(language)) add(language, { why: "missing", note: "", installedSince: false, missingSinceBuild: true });
    }
  }
  // The 5% rule is on the sum of the languages one line speaks of.
  const together = new Map(joinGaps(named).flatMap((line) => line.languages.map((language) => [language, line.languages])));
  for (const gap of named) (isSmall(shares, together.get(gap.language!)!) ? gaps.small : gaps.counted).push(gap);
  return gaps;
}

/** Whether tmb installs the language's tool; else it is the language's own toolchain. */
export function installsTool(language: string): boolean {
  const copy = languageNamed(language)?.tool?.copy;
  return copy !== undefined && !("program" in copy && !copy.programInstalls);
}

/** The step for a gap a lookup cannot tell is closed: the dashboard's button, which always builds. */
export const reindexStep = (): string => `press Re-index on the Code Graph page (\`${runningName()} dashboard\`)`;

/** The one way to close a gap. `newer`: the graph is left to a newer reader, so this build does not rebuild it. */
export function gapFix(gap: JoinedGap, newer: boolean): string {
  const program = runningName();
  if (newer) return `this ${program} is older than the graph's writer, so run \`${program} update\` or restart the session`;
  // A read rebuilds a graph once a tool it was built without is found, so most gaps need no build asked for.
  const rebuilt = "the next lookup of the code graph rebuilds it";
  const language = gap.languages[0];
  if (language === undefined) return `run \`${program} doctor\`, act on what it says, then ${reindexStep()}`;
  if (gap.installedSince) return `nothing to run: ${rebuilt}`;
  if (NO_RUNTIME.test(gap.note)) return `install Node.js or Bun; ${rebuilt}`;
  if (gap.why === "could not run") return `act on the reason \`${program} doctor\` shows, then ${reindexStep()}`;
  if (!installsTool(language)) return `install ${language}'s own toolchain; ${rebuilt}`;
  return `run \`${program} tools install\`; ${rebuilt}`;
}

/** What is wrong and what it costs, in a few words, for a sentence that already names the repo. */
export function gapText(gap: JoinedGap): string {
  if (gap.languages.length === 0) return `built without a language tool ("${gap.note.replace(/\s+/g, " ")}"), so calls are resolved by name and callers may be missing`;
  const files = `${gap.files} file${gap.files === 1 ? "" : "s"}`;
  const named = `${languageList(gap.languages)} (${files})`;
  if (gap.missingSinceBuild) return `${named}: its tool is missing now, so the next build resolves its calls by name and callers may be missing`;
  const what = gap.installedSince ? "was missing when the graph was built" : gap.why === "missing" ? "is missing" : "could not run";
  return `${named}: its tool ${what}, so its calls are resolved by name and callers may be missing`;
}

/** The repo's name in a warning: the workspace's name for it, else the project folder's. */
export const repoLabel = (projectDir: string, repo: string | null): string => repo ?? path.basename(path.resolve(projectDir));

/**
 * Where the background install (graph-tools.ts) stands with a gap: `said`, a sentence on its last failure,
 * "" when there is none, and `fix`, what the reader does, which is nothing while a server works on it.
 */
export function gapState(projectDir: string, repo: string | null, gap: JoinedGap, newer: boolean): { said: string; fix: string } {
  const fix = gapFix(gap, newer);
  const language = gap.languages[0];
  // What a server's build can close: a tool tmb installs, or one installed since the build.
  if (newer || language === undefined || NO_RUNTIME.test(gap.note) || !(gap.installedSince || (gap.why === "missing" && installsTool(language)))) return { said: "", fix };
  const program = runningName();
  if (isBuilding(projectDir, repo)) return { said: "", fix: `nothing to run: ${program} is installing language tools and rebuilding the graph in the background now, so look it up again in a few minutes` };
  const failed = gap.installedSince ? null : failureOf(projectDir, repo);
  if (failed === null) return { said: "", fix };
  const what = failed.download === true ? `${program}'s download of it failed` : `${program} could not install it`;
  const off = process.env.TMB_NO_UPDATE === "1" || installsOff(machinePlaces().stateDir);
  const retry = off ? "" : `; a session started after ${minute(Date.parse(failed.at) + RETRY_AFTER_MS)} tries again`;
  return { said: `${what} on ${minute(Date.parse(failed.at))}${retry}.`, fix };
}

/** One gap as a line that names the repo, the language, its file count, the cost and the fix. */
export function gapLine(projectDir: string, repo: string | null, gap: JoinedGap, newer: boolean): string {
  const { said, fix } = gapState(projectDir, repo, gap, newer);
  return `${repoLabel(projectDir, repo)}: ${gapText(gap)}.${said === "" ? "" : ` ${said}`} Fix: ${fix}.`;
}

/** The warning a graph answer carries; null when the repo's graph has no gap. */
export function gapWarning(projectDir: string, repo: string | null, db: Database): string | null {
  const gaps = layerGaps(db, BASE_LAYER);
  return gaps.counted.length === 0 ? null : `WARNING, the code graph is incomplete. ${joinGaps(gaps.counted).map((gap) => gapLine(projectDir, repo, gap, gaps.newer)).join(" ")}`;
}

/**
 * One line per gap of every repo tmb works in, from the graphs as last indexed; a graph that cannot be
 * used gives its refusal, and a repo with a commit to build from but no graph says so.
 */
export function projectGapLines(projectDir: string, store: Store): string[] {
  const repos = workspaceRepos(store);
  return (repos === null ? [null] : workingRepos(repos)).flatMap((repo) => {
    const problem = graphProblem(projectDir, repo);
    if (problem !== null) return [problem.message];
    if (lacksBaseGraph(projectDir, repo)) return baseBranchHasCommit(repoOfRow(store, projectDir, { repo })) ? [`${repoLabel(projectDir, repo)}: ${missingGraphLine(projectDir, repo)}`] : [];
    try {
      const db = openGraphDbReadOnly(projectDir, repo);
      try {
        const gaps = layerGaps(db, BASE_LAYER);
        return joinGaps(gaps.counted).map((gap) => gapLine(projectDir, repo, gap, gaps.newer));
      } finally {
        db.close();
      }
    } catch (error) {
      // An older graph refuses a read-only open until the next lookup upgrades it, which is no fault.
      const fault = readFault(projectDir, repo, error);
      return fault === null ? [] : [fault.message];
    }
  });
}

/** The languages of one graph that hold enough of its code to be named when their tool is missing. */
export function countedLanguages(db: Database): string[] {
  const shares = codeFiles(db, BASE_LAYER);
  const languages = [...shares.files.keys()];
  return languages.filter((language) => !isSmall(shares, languages.filter((other) => toolOf(other) === toolOf(language))));
}

/** The languages among `languages` whose tool runs on a JavaScript runtime, when a build at `places` would find none. */
export function lackingRuntime(languages: readonly string[], places: CopyPlaces = machinePlaces()): string[] {
  const needing = languages.filter((language) => {
    const copy = languageNamed(language)?.tool?.copy;
    return copy !== undefined && "library" in copy && copy.library === "typescript";
  });
  return needing.length === 0 || hasJsRuntime(places) ? [] : needing;
}
