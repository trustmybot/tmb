// The defects a scan finds without judgment: one finding per defect, listing every site it is at.
import path from "node:path";
import type { LineFacts } from "./lines.ts";
import { isPathLike, leadingCount } from "./lines.ts";

export const FINDING_TYPES = ["retired_name", "missing_path", "unknown_tool", "planned_closed_issue", "count_mismatch"] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export type Site = { page: string; line: number };
/** One defect: its type, what it is about, and every site it is at, in page and line order. */
export type Finding = { type: FindingType; subject: string; detail: string; sites: Site[] };

/** What the mechanical checks need to know beyond the pages: the files at the commit, tmb's tools, and the record's issues. */
export type MechanicalContext = {
  files: readonly string[];
  tools: ToolCatalog;
  /** The vocabulary's keys and aliases, lowercased: names the pages define, never unknown tools. */
  vocabularyNames: ReadonlySet<string>;
  /** True for a page whose backticked paths are examples: only its markdown links are checked. */
  isExamplePage(page: string): boolean;
  /** When the issue a reference cites was closed, if it was closed at the commit's time; null when open or unknown. */
  closedAt(ref: string): string | null;
};

/** tmb's tools as the unknown-tool check reads them. */
export type ToolCatalog = { isToolName(name: string): boolean; prefixes: readonly string[]; inputFields: ReadonlySet<string> };

const LIST_ITEM = /^(\s*)(?:\d+[.)]|[-*+])\s+\S/;
const HEADING = /^\s*#{1,6}\s/;
const SCHEME = /^[A-Za-z][\w+.-]*:/;
const COUNT_WINDOW = 10;

class Findings {
  private readonly byId = new Map<string, Finding>();
  add(type: FindingType, subject: string, detail: string, site: Site): void {
    const id = `${type}\0${subject}\0${detail}`;
    const finding = this.byId.get(id) ?? { type, subject, detail, sites: [] };
    if (!finding.sites.some((held) => held.page === site.page && held.line === site.line)) finding.sites.push(site);
    this.byId.set(id, finding);
  }
  sorted(): Finding[] {
    const order = (finding: Finding) => FINDING_TYPES.indexOf(finding.type);
    return [...this.byId.values()].sort((a, b) => order(a) - order(b) || a.subject.localeCompare(b.subject) || a.detail.localeCompare(b.detail));
  }
}

function existsIn(files: readonly string[]): (file: string) => boolean {
  const known = new Set<string>();
  for (const file of files) {
    known.add(file);
    for (let cut = file.lastIndexOf("/"); cut > 0; cut = file.lastIndexOf("/", cut - 1)) known.add(file.slice(0, cut));
  }
  return (file) => known.has(file);
}

function safeDecode(text: string): string {
  try {
    return decodeURI(text);
  } catch {
    return text;
  }
}

/** The repo path a link target points at from `page`, or null for a remote address or an anchor on the page. */
function linkTarget(page: string, target: string): string | null {
  if (SCHEME.test(target) || target.startsWith("#")) return null;
  const bare = safeDecode(target.replace(/[#?].*$/, ""));
  if (bare === "") return null;
  return path.posix.normalize(bare.startsWith("/") ? bare.slice(1) : path.posix.join(path.posix.dirname(page), bare)).replace(/\/$/, "");
}

const TABLE_ROW = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const ENDS_WITH_COLON = /:[*_]*\s*$/;
/** An item of the docs template's example list ("- **Example 1.** ..."), which illustrates the rule above it and enumerates nothing. */
const EXAMPLE_ITEM = /^\s*(?:\d+[.)]|[-*+])\s+[*_]*(?:Example|Edge case)\b/i;

const indentOf = (line: string) => line.length - line.trimStart().length;

const isOrdered = (item: RegExpExecArray) => /^\s*\d/.test(item[0]);

/**
 * How many items a list starting at `start` holds at its indentation; an item that starts with a count,
 * such as "Two hooks", counts as that many. The list ends where the marker changes between numbered and
 * bulleted, as markdown starts a new list there, and where the template's example items begin.
 */
function listLength(lines: readonly string[], start: number): number {
  const first = LIST_ITEM.exec(lines[start]!)!;
  const indent = first[1]!.length;
  let length = 0;
  for (let next = start; next < lines.length; next++) {
    const line = lines[next]!;
    if (line.trim() === "") continue;
    const item = LIST_ITEM.exec(line);
    if (item !== null && item[1]!.length === indent) {
      if (isOrdered(item) !== isOrdered(first) || EXAMPLE_ITEM.test(line)) break;
      length += leadingCount(line.slice(item[0].length - 1)) ?? 1;
    } else if (indentOf(line) <= indent || HEADING.test(line)) break;
  }
  return length;
}

/** How many body rows a table starting at `start` holds: its header and separator rows are no items. */
function tableLength(lines: readonly string[], start: number): number {
  let end = start;
  while (end < lines.length && TABLE_ROW.test(lines[end]!)) end++;
  const rows = end - start;
  return rows >= 2 && TABLE_SEPARATOR.test(lines[start + 1]!) ? rows - 2 : rows;
}

/**
 * The length of the list or table a count claim at `index` introduces; null when it introduces none.
 * A claim introduces one when its list or table starts on the next non-blank line or, for a line
 * ending with ":", within the next lines before a heading or a list item no deeper than the claim.
 */
function listedAfter(lines: readonly string[], index: number, claimIndent: number | null): number | null {
  const searches = ENDS_WITH_COLON.test(lines[index]!);
  for (let next = index + 1; next < lines.length && next <= index + COUNT_WINDOW; next++) {
    const line = lines[next]!;
    if (line.trim() === "") continue;
    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      if (claimIndent !== null && item[1]!.length <= claimIndent) return null;
      return EXAMPLE_ITEM.test(line) ? null : listLength(lines, next);
    }
    if (TABLE_ROW.test(line) && (claimIndent === null || indentOf(line) > claimIndent)) return tableLength(lines, next);
    if (!searches || HEADING.test(line)) return null;
  }
  return null;
}

/** Every mechanical defect in the pages; `texts` holds each page's full text for the list lengths. */
export function mechanicalFindings(pages: ReadonlyMap<string, LineFacts[]>, texts: ReadonlyMap<string, string>, context: MechanicalContext): Finding[] {
  const findings = new Findings();
  const exists = existsIn(context.files);
  const topLevel = new Set(context.files.map((file) => file.split("/")[0]!));
  const toolShaped = new RegExp(`^(?:${context.tools.prefixes.map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[a-z_]*$`);
  // A name ending in "_" mentions a prefix, and a name the vocabulary defines is no tool.
  const isUnknownTool = (span: string) =>
    /^[a-z][a-z_]*[a-z]$/.test(span) && toolShaped.test(span) && !context.vocabularyNames.has(span) && !context.tools.inputFields.has(span) && !context.tools.isToolName(span);
  for (const [page, facts] of pages) {
    const lines = texts.get(page)!.split("\n").map((line) => line.replace(/\r$/, ""));
    for (const fact of facts) {
      const site = { page, line: fact.row.line };
      for (const name of fact.retired) findings.add("retired_name", name, "", site);
      for (const target of fact.links) {
        const file = linkTarget(page, target);
        if (file !== null && !exists(file)) findings.add("missing_path", file, "", site);
      }
      const examplePage = context.isExamplePage(page);
      for (const span of fact.backticked) {
        if (isPathLike(span)) {
          if (examplePage) continue;
          const bare = span.replace(/^\.\//, "").replace(/\/$/, "");
          const fromPage = path.posix.normalize(path.posix.join(path.posix.dirname(page), bare));
          if (topLevel.has(bare.split("/")[0]!) && !exists(bare) && !exists(fromPage)) findings.add("missing_path", bare, "", site);
        } else if (isUnknownTool(span)) {
          findings.add("unknown_tool", span, "", site);
        }
      }
      if (fact.row.kinds.includes("planned")) {
        for (const ref of fact.issues) {
          const closedAt = context.closedAt(ref);
          if (closedAt !== null) findings.add("planned_closed_issue", ref, `closed ${closedAt}`, site);
        }
      }
      // A heading names a section and a table row is itself an item: neither introduces a list.
      if (fact.count !== null && !HEADING.test(lines[fact.row.line - 1]!) && !TABLE_ROW.test(lines[fact.row.line - 1]!)) {
        const indent = LIST_ITEM.exec(lines[fact.row.line - 1]!)?.[1]!.length ?? null;
        const listed = listedAfter(lines, fact.row.line - 1, indent);
        if (listed !== null && listed !== fact.count.said) findings.add("count_mismatch", fact.count.claim, `says ${fact.count.said}, lists ${listed}`, site);
      }
    }
  }
  return findings.sorted();
}
