// Where a repo's code graph is incomplete because a language's tool is missing or could not run.
// Read from what the graph stores (its layer's notes and its files table), so a session start and a
// graph read start no language tool's process; `tmb doctor`, which may, also gives the tools found now.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";
import { runningName } from "../platform/index.ts";
import { BASE_LAYER, EXTRACTOR_VERSION, graphDbPath, languageNamed, layerNoteParts, layerRow, openGraphDbReadOnly, type ToolRow, TYPE_BASED } from "../graph/index.ts";
import type { Store } from "../record/index.ts";
import { workingRepos, workspaceRepos } from "./repos.ts";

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

export type LayerGaps = {
  /** The gaps to warn about. */
  counted: ToolGap[];
  /** Those of languages under TOOL_WARNING_SHARE: listed as information only. */
  small: ToolGap[];
  /** A newer reader than this build's wrote the layer, so this build does not rebuild it. */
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

type Shares = { total: number; files: ReadonlyMap<string, number> };

/** The layer's code files, in all and per language. */
function codeFiles(db: Database, layer: string): Shares {
  const rows = db.query("SELECT lang, count(*) AS n FROM files WHERE layer = ? AND language_type = 'programming' GROUP BY lang").all(layer) as { lang: string | null; n: number }[];
  return { total: rows.reduce((sum, row) => sum + row.n, 0), files: new Map(rows.flatMap((row) => (row.lang === null ? [] : [[row.lang, row.n]]))) };
}

const isSmall = (shares: Shares, language: string): boolean => shares.total > 0 && (shares.files.get(language) ?? 0) / shares.total < TOOL_WARNING_SHARE;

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
    return languages === null || !languages.every((language) => isSmall(shares, language));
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
  const gaps: LayerGaps = { counted: [], small: [], newer: row !== null && row.extractor > EXTRACTOR_VERSION };
  if (row === null) return gaps;
  const parts = [...new Set([...layerNoteParts(row.strategy_note), ...layerNoteParts(row.actionable_note)])].filter((part) => WITHOUT_TOOL.test(part));
  if (parts.length === 0 && rows.length === 0) return gaps;
  const shares = codeFiles(db, layer);
  const found = new Map(rows.map((tool) => [tool.language, tool.whose]));
  const noted = new Set<string>();
  const add = (language: string, gap: Omit<ToolGap, "language" | "files">) => {
    noted.add(language);
    (isSmall(shares, language) ? gaps.small : gaps.counted).push({ language, files: shares.files.get(language) ?? 0, ...gap });
  };
  for (const part of parts) {
    const named = NAMED_PART.exec(part);
    const languages = named === null ? null : headLanguages(named[1]!);
    const why = MISSING_TOOL.test(part) ? "missing" : "could not run";
    if (languages === null) {
      gaps.counted.push({ language: null, files: 0, why, note: part, installedSince: false, missingSinceBuild: false });
      continue;
    }
    for (const language of languages) {
      const whose = found.get(language);
      add(language, { why, note: part, installedSince: why === "missing" && whose !== undefined && whose !== null && whose !== "missing", missingSinceBuild: false });
    }
  }
  // A layer built by name-based resolution by choice waits on no tool.
  if (row.strategy === TYPE_BASED) {
    for (const [language, whose] of found) {
      if (whose === "missing" && !noted.has(language) && shares.files.has(language)) add(language, { why: "missing", note: "", installedSince: false, missingSinceBuild: true });
    }
  }
  return gaps;
}

/** Whether tmb installs the language's tool; else it is the language's own toolchain. */
export function installsTool(language: string): boolean {
  const copy = languageNamed(language)?.tool?.copy;
  return copy !== undefined && !("program" in copy && !copy.programInstalls);
}

/** The one way to close a gap. `newer`: a newer reader wrote the graph, so this build cannot rebuild it. */
export function gapFix(gap: ToolGap, newer: boolean): string {
  const program = runningName();
  if (newer) return `this ${program} is older than the graph's writer, so run \`${program} update\` or restart the session`;
  const index = `\`${program} index\``;
  if (gap.language === null) return `run \`${program} doctor\`, act on what it says, then ${index}`;
  if (gap.installedSince) return `run ${index}`;
  if (gap.why === "could not run") return `act on the reason \`${program} doctor\` shows, then run ${index}`;
  if (!installsTool(gap.language)) return `install ${gap.language}'s own toolchain, then run ${index}`;
  return `run \`${program} tools install\`, then ${index}`;
}

/** What is wrong and what it costs, in a few words, for a sentence that already names the repo. */
export function gapText(gap: ToolGap): string {
  if (gap.language === null) return `built without a language tool ("${gap.note.replace(/\s+/g, " ")}"), so calls are resolved by name and callers may be missing`;
  const files = `${gap.files} file${gap.files === 1 ? "" : "s"}`;
  if (gap.missingSinceBuild) return `${gap.language} (${files}): its tool is missing now, so the next build resolves its calls by name and callers may be missing`;
  const what = gap.installedSince ? "was missing when the graph was built" : gap.why === "missing" ? "is missing" : "could not run";
  return `${gap.language} (${files}): its tool ${what}, so its calls are resolved by name and callers may be missing`;
}

/** The repo's name in a warning: the workspace's name for it, else the project folder's. */
export const repoLabel = (projectDir: string, repo: string | null): string => repo ?? path.basename(path.resolve(projectDir));

/** One gap as a line that names the repo, the language, its file count, the cost and the fix. */
export function gapLine(projectDir: string, repo: string | null, gap: ToolGap, newer: boolean): string {
  return `${repoLabel(projectDir, repo)}: ${gapText(gap)}. Fix: ${gapFix(gap, newer)}.`;
}

/** The warning a graph answer carries; null when the repo's graph has no gap. */
export function gapWarning(projectDir: string, repo: string | null, db: Database): string | null {
  const gaps = layerGaps(db, BASE_LAYER);
  return gaps.counted.length === 0 ? null : `WARNING, the code graph is incomplete. ${gaps.counted.map((gap) => gapLine(projectDir, repo, gap, gaps.newer)).join(" ")}`;
}

/** One line per gap of every repo tmb works in, from the graphs as last indexed; a graph that cannot be read gives none. */
export function projectGapLines(projectDir: string, store: Store): string[] {
  const repos = workspaceRepos(store);
  return (repos === null ? [null] : workingRepos(repos)).flatMap((repo) => {
    if (!existsSync(graphDbPath(projectDir, repo))) return [];
    try {
      const db = openGraphDbReadOnly(projectDir, repo);
      try {
        const gaps = layerGaps(db, BASE_LAYER);
        return gaps.counted.map((gap) => gapLine(projectDir, repo, gap, gaps.newer));
      } finally {
        db.close();
      }
    } catch {
      return [];
    }
  });
}

/** The languages of one graph that hold enough of its code to be named when their tool is missing. */
export function countedLanguages(db: Database): string[] {
  const shares = codeFiles(db, BASE_LAYER);
  return [...shares.files.keys()].filter((language) => !isSmall(shares, language));
}
