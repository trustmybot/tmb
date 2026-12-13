// The defects a scan finds without judgment: one finding per defect, listing every site it is at.
import path from "node:path";
import type { LineFacts } from "./lines.ts";
import { isPathLike } from "./lines.ts";

export const FINDING_TYPES = ["retired_name", "missing_path", "unknown_tool", "planned_closed_issue", "count_mismatch"] as const;
export type FindingType = (typeof FINDING_TYPES)[number];

export type Site = { page: string; line: number };
/** One defect: its type, what it is about, and every site it is at, in page and line order. */
export type Finding = { type: FindingType; subject: string; detail: string; sites: Site[] };

/** What the mechanical checks need to know beyond the pages: the files at the commit, tmb's tools, and the record's issues. */
export type MechanicalContext = {
  files: readonly string[];
  tools: ToolCatalog;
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

/** The length of the list that starts within the next lines after `index`, at one indentation; null when none starts there. */
function listLengthAfter(lines: readonly string[], index: number, claimIndent: number | null): number | null {
  let start = -1;
  for (let next = index + 1; next < lines.length && next <= index + COUNT_WINDOW; next++) {
    const item = LIST_ITEM.exec(lines[next]!);
    if (item !== null && (claimIndent === null || item[1]!.length > claimIndent)) {
      start = next;
      break;
    }
    if (HEADING.test(lines[next]!)) return null;
  }
  if (start < 0) return null;
  const indent = LIST_ITEM.exec(lines[start]!)![1]!.length;
  let length = 0;
  for (let next = start; next < lines.length; next++) {
    const line = lines[next]!;
    if (line.trim() === "") continue;
    const item = LIST_ITEM.exec(line);
    const lineIndent = line.length - line.trimStart().length;
    if (item !== null && item[1]!.length === indent) length++;
    else if (lineIndent <= indent || HEADING.test(line)) break;
  }
  return length;
}

/** Every mechanical defect in the pages; `texts` holds each page's full text for the list lengths. */
export function mechanicalFindings(pages: ReadonlyMap<string, LineFacts[]>, texts: ReadonlyMap<string, string>, context: MechanicalContext): Finding[] {
  const findings = new Findings();
  const exists = existsIn(context.files);
  const topLevel = new Set(context.files.map((file) => file.split("/")[0]!));
  const toolShaped = new RegExp(`^(?:${context.tools.prefixes.map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[a-z_]*$`);
  for (const [page, facts] of pages) {
    const lines = texts.get(page)!.split("\n").map((line) => line.replace(/\r$/, ""));
    for (const fact of facts) {
      const site = { page, line: fact.row.line };
      for (const name of fact.retired) findings.add("retired_name", name, "", site);
      for (const target of fact.links) {
        const file = linkTarget(page, target);
        if (file !== null && !exists(file)) findings.add("missing_path", file, "", site);
      }
      for (const span of fact.backticked) {
        if (isPathLike(span)) {
          const bare = span.replace(/^\.\//, "").replace(/\/$/, "");
          const fromPage = path.posix.normalize(path.posix.join(path.posix.dirname(page), bare));
          if (topLevel.has(bare.split("/")[0]!) && !exists(bare) && !exists(fromPage)) findings.add("missing_path", bare, "", site);
        } else if (/^[a-z][a-z_]*$/.test(span) && toolShaped.test(span) && !context.tools.inputFields.has(span) && !context.tools.isToolName(span)) {
          findings.add("unknown_tool", span, "", site);
        }
      }
      if (fact.row.kinds.includes("planned")) {
        for (const ref of fact.issues) {
          const closedAt = context.closedAt(ref);
          if (closedAt !== null) findings.add("planned_closed_issue", ref, `closed ${closedAt}`, site);
        }
      }
      if (fact.count !== null) {
        const indent = LIST_ITEM.exec(lines[fact.row.line - 1]!)?.[1]!.length ?? null;
        const listed = listLengthAfter(lines, fact.row.line - 1, indent);
        if (listed !== null && listed !== fact.count.said) findings.add("count_mismatch", fact.count.claim, `says ${fact.count.said}, lists ${listed}`, site);
      }
    }
  }
  return findings.sorted();
}
