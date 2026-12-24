// The rules scan: reads the pages in scope at one commit, classifies every line, finds the
// mechanical defects, groups the claims by key and pins the record's decisions to the commit's
// time. Same input, same output: every list is sorted and nothing carries the time of the run.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { HandlerError } from "../platform/index.ts";
import { ignoredPaths, readCommitTree, readFilesAt } from "./git-tree.ts";
import { classifyPage, type Kind, KINDS, type LineFacts, type LineRow, orderTerms } from "./lines.ts";
import { type Finding, FINDING_TYPES, mechanicalFindings, type Site, type ToolCatalog } from "./mechanical.ts";
import { outFolderIn } from "./out-folder.ts";
import { parseVocabulary, type VocabularyTerm } from "./vocabulary.ts";

/** A decision or note on an issue, as the record holds it. */
export type RecordEntry = { id: string; kind: "decision" | "note"; body: string; createdAt: string };

/** What the scan reads of the record, through the issue references the pages cite. */
export type RulesRecord = {
  /** The record id of the issue a reference (#N or owner/repo#N) cites; null when the record holds none, or several. */
  issueOf(ref: string): string | null;
  /** The issue's reference as the record names it, such as owner/repo#12; null for a local issue. */
  refOf(issueId: string): string | null;
  /** When the issue was closed, if its state at `at` was closed; null when it was open then. */
  closedAt(issueId: string, at: string): string | null;
  /** The issue's decisions and notes. */
  entries(issueId: string): RecordEntry[];
  /** The names the record's schema defines: its record kinds, tables and columns. */
  schemaNames: ReadonlySet<string>;
};

export type RulesScanInput = {
  dir: string;
  /** The commit, branch or tag to read. */
  commit: string;
  /** Path globs; left out, every tracked .md file but CHANGELOG*. */
  paths?: readonly string[];
  /** The repo path of the vocabulary file, read at the commit. */
  vocabulary?: string;
  /** Globs of the pages whose backticked paths are examples, so only their markdown links are checked; left out, DEFAULT_EXAMPLES. */
  examples?: readonly string[];
  /** The folder to write to; relative to `dir`. Left out, .tmb/doc-review/<commit's first 8>/. */
  out?: string;
  tools: ToolCatalog;
  record: RulesRecord;
};

export type TableRow = { text: string; kinds: Kind[]; also: string[]; sites: Site[] };
export type DecisionRow = { issue: string; issueId: string; kind: RecordEntry["kind"]; id: string; createdAt: string; body: string };

export type RulesScanSummary = {
  commit: string;
  committedAt: string;
  out: string;
  vocabulary: string | null;
  pages: number;
  linesInScope: number;
  linesWritten: number;
  kinds: Record<Kind, number>;
  claims: { total: number; tabled: number; untabled: number };
  tables: { key: string; file: string; rows: number }[];
  mechanical: Record<(typeof FINDING_TYPES)[number], number>;
  decisions: { issues: number; kept: number; dropped: number; unresolved: string[] };
};

export type RulesScanResult = {
  summary: RulesScanSummary;
  lines: LineRow[];
  mechanical: Finding[];
  tables: Map<string, { file: string; rows: TableRow[] }>;
  decisions: DecisionRow[];
};

/** A glob as a pattern: ** crosses folders, * and ? stay in one; a pattern with neither also takes the folder of that name. */
export function globPattern(glob: string): RegExp {
  const trimmed = glob.trim().replace(/^\.\//, "").replace(/\/$/, "");
  let source = "";
  for (let at = 0; at < trimmed.length; at++) {
    const char = trimmed[at]!;
    if (char === "*" && trimmed[at + 1] === "*") {
      source += trimmed[at + 2] === "/" ? "(?:.*/)?" : ".*";
      at += trimmed[at + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(/[*?]/.test(trimmed) ? `^${source}$` : `^${source}(?:/.*)?$`);
}

/** The files of `files` the scan reads as pages: those `paths` matches; left out, every .md file but CHANGELOG*. */
export function pagesInScope(files: readonly string[], paths: readonly string[] | undefined): string[] {
  if (paths === undefined) return files.filter((file) => file.endsWith(".md") && !path.posix.basename(file).startsWith("CHANGELOG"));
  const patterns = paths.map(globPattern);
  return files.filter((file) => patterns.some((pattern) => pattern.test(file)));
}

/** The pages that write example paths by rule: prompts, skills, roles and their references. */
export const DEFAULT_EXAMPLES = ["prompts/**", "**/SKILL.md", "**/ROLE.md", "**/references/**"] as const;

const jsonl = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
const bySite = (a: Site, b: Site) => a.page.localeCompare(b.page) || a.line - b.line;

/** A key as a file name: characters other than letters, digits, dot, dash and underscore become _, and a clash takes a number. */
function tableFiles(keys: readonly string[]): Map<string, string> {
  const files = new Map<string, string>();
  const taken = new Set<string>();
  for (const key of keys) {
    const base = key.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}-${n}`;
    taken.add(name.toLowerCase());
    files.set(key, `tables/${name}.jsonl`);
  }
  return files;
}

/** The non-prose claims grouped by key: tables only for keys on two pages or more, each claim in the first such key's table. */
function claimTables(rows: readonly LineRow[]): { tables: Map<string, { file: string; rows: TableRow[] }>; total: number; tabled: number } {
  const pagesOf = new Map<string, Set<string>>();
  for (const row of rows) for (const key of row.keys) (pagesOf.get(key) ?? pagesOf.set(key, new Set()).get(key)!).add(row.page);
  const tabledKeys = [...pagesOf].filter(([, pages]) => pages.size >= 2).map(([key]) => key).sort();
  const files = tableFiles(tabledKeys);
  const grouped = new Map<string, Map<string, TableRow>>();
  let total = 0;
  let tabled = 0;
  for (const row of rows) {
    if (row.kinds.includes("prose")) continue;
    total++;
    const key = row.keys.find((candidate) => files.has(candidate));
    if (key === undefined) continue;
    tabled++;
    const text = row.text.trim().replace(/\s+/g, " ");
    const table = grouped.get(key) ?? grouped.set(key, new Map()).get(key)!;
    const held = table.get(text) ?? { text, kinds: [], also: [], sites: [] };
    held.kinds = KINDS.filter((kind) => held.kinds.includes(kind) || row.kinds.includes(kind));
    held.also = [...new Set([...held.also, ...row.keys.filter((other) => other !== key)])].sort();
    held.sites.push({ page: row.page, line: row.line });
    table.set(text, held);
  }
  const tables = new Map<string, { file: string; rows: TableRow[] }>();
  for (const key of tabledKeys) {
    const table = grouped.get(key);
    if (table === undefined) continue;
    const tableRows = [...table.values()].map((row) => ({ ...row, sites: row.sites.sort(bySite) })).sort((a, b) => bySite(a.sites[0]!, b.sites[0]!) || a.text.localeCompare(b.text));
    tables.set(key, { file: files.get(key)!, rows: tableRows });
  }
  return { tables, total, tabled };
}

/** The decisions and notes on each issue the pages cite, made at or before the commit's time, newest first per issue. */
function pinnedDecisions(refs: readonly string[], record: RulesRecord, committedAt: string): { rows: DecisionRow[]; issues: number; dropped: number; unresolved: string[] } {
  const cutoff = Date.parse(committedAt);
  const issues = new Map<string, string>();
  const unresolved: string[] = [];
  for (const ref of refs) {
    const id = record.issueOf(ref);
    if (id === null) unresolved.push(ref);
    else if (!issues.has(id)) issues.set(id, record.refOf(id) ?? ref);
  }
  const rows: DecisionRow[] = [];
  let dropped = 0;
  for (const [issueId, issue] of issues) {
    for (const entry of record.entries(issueId)) {
      if (Date.parse(entry.createdAt) > cutoff) dropped++;
      else rows.push({ issue, issueId, kind: entry.kind, id: entry.id, createdAt: entry.createdAt, body: entry.body });
    }
  }
  rows.sort((a, b) => a.issue.localeCompare(b.issue) || a.issueId.localeCompare(b.issueId) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  return { rows, issues: issues.size, dropped, unresolved: unresolved.sort() };
}

/** The file that defines tmb's operations, the tools its server publishes. */
export const OPERATION_TABLE = "src/engine/tools/handlers/operation-table.ts";
/** The object literal the operations are defined in, up to its closing brace at the line's start. */
const OPERATIONS_BLOCK = /^(?:export )?const (?:DEFINITIONS|OPERATIONS) = \{\n([\s\S]*?)^\}/m;
const OPERATION_KEY = /^ {2}([a-z][a-z0-9_]*): \{/gm;

const CODE_GRAPH_PACKAGE = "@trustmybot/code-graph";
const CODE_GRAPH_TOOL_PREFIX = "code_graph_";

/** The code-graph a package.json names: the version in its release URL, or what stands there when it is no such URL; null when it names none. */
function namedCodeGraph(manifest: { dependencies?: Record<string, unknown> }): string | null {
  const spec = manifest.dependencies?.[CODE_GRAPH_PACKAGE];
  return typeof spec === "string" ? (/\/releases\/download\/v([^/]+)\//.exec(spec)?.[1] ?? spec) : null;
}

/**
 * `tools` with the operations the commit defines added, when the commit is tmb's own source: its
 * package.json names `tmb` and it holds OPERATION_TABLE. A branch that adds a tool then names it
 * before the running build knows it. When that package.json names another @trustmybot/code-graph
 * than the one this process loaded, every `code_graph_*` name is accepted too: the package serves
 * those tools, and the repo's own prompt lint checks their exact names against the installed package.
 * Elsewhere, or when nothing applies, `tools` alone.
 */
function toolsAtCommit(dir: string, commit: string, files: readonly string[], tools: ToolCatalog): ToolCatalog {
  if (!files.includes(OPERATION_TABLE) || !files.includes("package.json")) return tools;
  const texts = readFilesAt(dir, commit, ["package.json", OPERATION_TABLE]);
  let manifest: { name?: unknown; dependencies?: Record<string, unknown> };
  try {
    manifest = JSON.parse(texts.get("package.json") ?? "") as typeof manifest;
  } catch {
    return tools;
  }
  if (manifest.name !== "tmb") return tools;
  const block = OPERATIONS_BLOCK.exec(texts.get(OPERATION_TABLE) ?? "")?.[1] ?? "";
  const defined = new Set([...block.matchAll(OPERATION_KEY)].map((key) => key[1]!));
  const named = namedCodeGraph(manifest);
  const pinMoved = named !== null && named !== (tools.codeGraph ?? namedCodeGraph(pkg));
  if (defined.size === 0 && !pinMoved) return tools;
  return { ...tools, isToolName: (tool) => defined.has(tool) || (pinMoved && tool.startsWith(CODE_GRAPH_TOOL_PREFIX)) || tools.isToolName(tool) };
}

/** Reads and classifies the pages at the commit; writes nothing. */
export function scanRules(input: RulesScanInput): RulesScanResult {
  const tree = readCommitTree(input.dir, input.commit);
  let terms: VocabularyTerm[] = [];
  if (input.vocabulary !== undefined) {
    const vocabulary = input.vocabulary.replace(/^\.\//, "");
    const text = readFilesAt(input.dir, tree.commit, [vocabulary]).get(vocabulary);
    if (text === undefined) throw new HandlerError("not_found", `no vocabulary file ${vocabulary} at ${tree.commit.slice(0, 8)}: give the repo path of a committed file`);
    terms = orderTerms(parseVocabulary(text, vocabulary));
  }
  const vocabularyPath = input.vocabulary?.replace(/^\.\//, "") ?? null;
  const pages = pagesInScope(tree.files, input.paths).filter((file) => file !== vocabularyPath);
  const texts = readFilesAt(input.dir, tree.commit, pages);
  const facts = new Map<string, LineFacts[]>();
  let linesInScope = 0;
  for (const page of pages) {
    const text = texts.get(page);
    if (text === undefined) continue;
    linesInScope += text.split("\n").filter((line) => line.trim() !== "").length;
    facts.set(page, classifyPage(page, text, terms));
  }
  const lines = [...facts.values()].flat().map((fact) => fact.row);
  const record = input.record;
  const closedAt = (ref: string) => {
    const id = record.issueOf(ref);
    return id === null ? null : record.closedAt(id, tree.committedAt);
  };
  const vocabularyNames = new Set(terms.filter((term) => !term.retired).map((term) => term.term.toLowerCase()));
  const examples = (input.examples ?? DEFAULT_EXAMPLES).map(globPattern);
  const isExamplePage = (page: string) => examples.some((pattern) => pattern.test(page));
  const mechanical = mechanicalFindings(facts, texts, { files: tree.files, tools: toolsAtCommit(input.dir, tree.commit, tree.files, input.tools), vocabularyNames, recordNames: record.schemaNames, isExamplePage, closedAt, ignoredAmong: (paths) => ignoredPaths(input.dir, paths) });
  const { tables, total, tabled } = claimTables(lines);
  const refs = [...new Set([...facts.values()].flat().flatMap((fact) => fact.issues))].sort();
  const decisions = pinnedDecisions(refs, record, tree.committedAt);
  const kinds = Object.fromEntries(KINDS.map((kind) => [kind, lines.filter((row) => row.kinds.includes(kind)).length])) as Record<Kind, number>;
  const summary: RulesScanSummary = {
    commit: tree.commit,
    committedAt: tree.committedAt,
    out: input.out ?? path.posix.join(".tmb", "doc-review", tree.commit.slice(0, 8)),
    vocabulary: vocabularyPath,
    pages: facts.size,
    linesInScope,
    linesWritten: lines.length,
    kinds,
    claims: { total, tabled, untabled: total - tabled },
    tables: [...tables].map(([key, table]) => ({ key, file: table.file, rows: table.rows.length })),
    mechanical: Object.fromEntries(FINDING_TYPES.map((type) => [type, mechanical.filter((finding) => finding.type === type).length])) as RulesScanSummary["mechanical"],
    decisions: { issues: decisions.issues, kept: decisions.rows.length, dropped: decisions.dropped, unresolved: decisions.unresolved },
  };
  return { summary, lines, mechanical, tables, decisions: decisions.rows };
}

/**
 * Writes a scan's files into its out folder, resolved from `dir`: lines.jsonl, mechanical.jsonl,
 * tables/<key>.jsonl, decisions.jsonl and summary.json. Earlier tables there are removed first, so
 * the folder holds only this scan's; nothing outside the folder is touched, and a folder that is the
 * repo itself or resolves outside it is refused.
 */
export function writeRulesScan(dir: string, result: RulesScanResult): string {
  const out = outFolderIn(dir, result.summary.out);
  const tablesDir = path.join(out, "tables");
  mkdirSync(tablesDir, { recursive: true });
  for (const entry of readdirSync(tablesDir)) if (entry.endsWith(".jsonl")) rmSync(path.join(tablesDir, entry), { force: true });
  writeFileSync(path.join(out, "lines.jsonl"), jsonl(result.lines));
  writeFileSync(path.join(out, "mechanical.jsonl"), jsonl(result.mechanical));
  for (const table of result.tables.values()) writeFileSync(path.join(out, table.file), jsonl(table.rows));
  writeFileSync(path.join(out, "decisions.jsonl"), jsonl(result.decisions));
  writeFileSync(path.join(out, "summary.json"), `${JSON.stringify(result.summary, null, 2)}\n`);
  return out;
}

