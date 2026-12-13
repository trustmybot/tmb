// The rules check's merge step: the scan's mechanical findings and the judgment agents' findings in one
// list of items, where findings that share a site (the same page and line) are one item. Nothing is
// lost: each item keeps every finding it joins whole. Same folder, same bytes.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HandlerError } from "../platform/index.ts";
import { FINDING_TYPES, type Site } from "./mechanical.ts";
import { outFolderIn } from "./out-folder.ts";

export const FINDING_KINDS = ["fix", "question"] as const;

/** One finding as findings/*.jsonl holds it, and as a mechanical finding becomes. */
export type JudgedFinding = { id: string; check: string; kind: (typeof FINDING_KINDS)[number]; sites: Site[]; keys: string[]; text: string };

/** Findings joined by shared sites: their ids, sites and keys, and each finding whole, sorted by id. */
export type MergedItem = { ids: string[]; sites: Site[]; keys: string[]; findings: JudgedFinding[] };

export type RulesMergeSummary = {
  out: string;
  /** Each file read, from the out folder, with its findings. */
  sources: { file: string; findings: number }[];
  findingsIn: number;
  itemsOut: number;
  merged: number;
  /** True when every input id is in exactly one item. */
  everyIdOnce: boolean;
};

export const ITEMS_FILE = "items.jsonl";
export const MERGE_SUMMARY_FILE = "merge-summary.json";

const bySite = (a: Site, b: Site) => a.page.localeCompare(b.page) || a.line - b.line;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isSites = (value: unknown): value is Site[] =>
  Array.isArray(value) && value.every((site) => isObject(site) && typeof site.page === "string" && site.page !== "" && Number.isInteger(site.line) && (site.line as number) >= 1);
const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/** The rows of a jsonl file, each with its line number; refused at the first line that is not JSON. */
function readRows(file: string, name: string): { line: number; row: unknown }[] {
  const rows: { line: number; row: unknown }[] = [];
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((text, index) => {
      if (text.trim() === "") return;
      try {
        rows.push({ line: index + 1, row: JSON.parse(text) });
      } catch {
        throw new HandlerError("invalid_input", `${name} line ${index + 1} is not JSON: write one JSON object per line`);
      }
    });
  return rows;
}

function refuse(name: string, line: number, what: string): never {
  throw new HandlerError("invalid_input", `${name} line ${line} ${what}: each row needs id, check, kind ("fix" or "question"), sites [{page, line}], keys [] and text`);
}

function judgedFinding(row: unknown, name: string, line: number): JudgedFinding {
  if (!isObject(row)) refuse(name, line, "is not an object");
  if (typeof row.id !== "string" || row.id.trim() === "") refuse(name, line, "has no id");
  if (typeof row.check !== "string" || row.check.trim() === "") refuse(name, line, "has no check");
  if (!FINDING_KINDS.includes(row.kind as JudgedFinding["kind"])) refuse(name, line, `has kind ${JSON.stringify(row.kind ?? null)}`);
  if (!isSites(row.sites)) refuse(name, line, "has no sites list of {page, line}");
  if (!isStrings(row.keys)) refuse(name, line, "has no keys list");
  if (typeof row.text !== "string") refuse(name, line, "has no text");
  return { id: row.id, check: row.check, kind: row.kind as JudgedFinding["kind"], sites: row.sites, keys: row.keys, text: row.text };
}

/** A mechanical.jsonl row as a finding: id mech:<type>:<subject>, numbered :2, :3 when one type and subject repeat. */
function mechanicalFindings(file: string): JudgedFinding[] {
  const name = "mechanical.jsonl";
  const taken = new Map<string, number>();
  return readRows(file, name).map(({ line, row }) => {
    if (!isObject(row) || !FINDING_TYPES.includes(row.type as (typeof FINDING_TYPES)[number]) || typeof row.subject !== "string" || typeof row.detail !== "string" || !isSites(row.sites)) {
      throw new HandlerError("invalid_input", `${name} line ${line} is not a rules_scan finding of type, subject, detail and sites: run rules_scan again`);
    }
    const base = `mech:${row.type}:${row.subject}`;
    const seen = (taken.get(base) ?? 0) + 1;
    taken.set(base, seen);
    const text = row.detail === "" ? `${row.type}: ${row.subject}` : `${row.type}: ${row.subject} (${row.detail})`;
    return { id: seen === 1 ? base : `${base}:${seen}`, check: row.type as string, kind: "fix", sites: row.sites, keys: [], text };
  });
}

/** Findings sharing a site joined into items, connected through any chain of shared sites. */
function joinBySite(findings: readonly JudgedFinding[]): MergedItem[] {
  const parent = findings.map((_, index) => index);
  const root = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]!]!;
    return index;
  };
  const firstAt = new Map<string, number>();
  findings.forEach((finding, index) => {
    for (const site of finding.sites) {
      const key = `${site.page}\0${site.line}`;
      const held = firstAt.get(key);
      if (held === undefined) firstAt.set(key, index);
      else parent[root(index)] = root(held);
    }
  });
  const groups = new Map<number, JudgedFinding[]>();
  findings.forEach((finding, index) => (groups.get(root(index)) ?? groups.set(root(index), []).get(root(index))!).push(finding));
  const items = [...groups.values()].map((group): MergedItem => {
    const sorted = [...group].sort((a, b) => a.id.localeCompare(b.id));
    const sites = new Map<string, Site>();
    for (const finding of sorted) for (const site of finding.sites) sites.set(`${site.page}\0${site.line}`, { page: site.page, line: site.line });
    return {
      ids: sorted.map((finding) => finding.id),
      sites: [...sites.values()].sort(bySite),
      keys: [...new Set(sorted.flatMap((finding) => finding.keys))].sort(),
      findings: sorted.map((finding) => ({ ...finding, sites: [...finding.sites].sort(bySite) })),
    };
  });
  const firstSite = (item: MergedItem) => item.sites[0];
  return items.sort((a, b) => {
    const [siteA, siteB] = [firstSite(a), firstSite(b)];
    if (siteA === undefined || siteB === undefined) return (siteA === undefined ? 1 : 0) - (siteB === undefined ? 1 : 0) || a.ids[0]!.localeCompare(b.ids[0]!);
    return bySite(siteA, siteB) || a.ids[0]!.localeCompare(b.ids[0]!);
  });
}

/**
 * Merges the findings in a rules_scan out folder: mechanical.jsonl and every findings/*.jsonl.
 * Writes items.jsonl and merge-summary.json there and returns the summary; refuses a missing scan,
 * a malformed row (naming its file and line), an id two rows share, and an out folder that is the
 * repo itself or resolves outside it.
 */
export function mergeRules(dir: string, out: string): RulesMergeSummary {
  const folder = outFolderIn(dir, out);
  const mechanicalFile = path.join(folder, "mechanical.jsonl");
  if (!existsSync(mechanicalFile)) throw new HandlerError("not_found", `no mechanical.jsonl in ${out}: run rules_scan first, or give the out folder it wrote`);
  const sources: { file: string; findings: JudgedFinding[] }[] = [{ file: "mechanical.jsonl", findings: mechanicalFindings(mechanicalFile) }];
  const findingsDir = path.join(folder, "findings");
  const judged = existsSync(findingsDir) ? readdirSync(findingsDir).filter((entry) => entry.endsWith(".jsonl")).sort() : [];
  for (const entry of judged) {
    const name = `findings/${entry}`;
    sources.push({ file: name, findings: readRows(path.join(findingsDir, entry), name).map(({ line, row }) => judgedFinding(row, name, line)) });
  }
  const seenAt = new Map<string, string>();
  for (const source of sources) {
    source.findings.forEach((finding) => {
      const held = seenAt.get(finding.id);
      if (held !== undefined) throw new HandlerError("invalid_input", `${source.file} repeats the id ${finding.id}, already in ${held}: give each finding its own id`);
      seenAt.set(finding.id, source.file);
    });
  }
  const findings = sources.flatMap((source) => source.findings);
  const items = joinBySite(findings);
  const placed = items.flatMap((item) => item.ids);
  const placedOnce = new Set(placed);
  const summary: RulesMergeSummary = {
    out,
    sources: sources.map((source) => ({ file: source.file, findings: source.findings.length })),
    findingsIn: findings.length,
    itemsOut: items.length,
    merged: findings.length - items.length,
    everyIdOnce: placed.length === findings.length && placedOnce.size === placed.length && findings.every((finding) => placedOnce.has(finding.id)),
  };
  writeFileSync(path.join(folder, ITEMS_FILE), items.map((item) => JSON.stringify(item)).join("\n") + (items.length > 0 ? "\n" : ""));
  writeFileSync(path.join(folder, MERGE_SUMMARY_FILE), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}
