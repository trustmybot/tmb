// The bibliography's norms (PAPER_REVIEW.md section 10.6), from citation practice in APA 7: the
// registry's `norms.bibliography` declares the paper's own identity and which checks run, and each
// check reads the reference list of the document graph, whichever reader built it. A reference
// entry's title, year, authors, DOI and URL are read from its text, as APA or a numbered style writes them.
import type { DocumentGraph, Reference } from "./document.ts";

export const BIBLIOGRAPHY_CHECKS = ["self_entry", "duplicate_entry", "uncited_entry", "missing_field"] as const;
export type BibliographyCheck = (typeof BIBLIOGRAPHY_CHECKS)[number];
export const ENTRY_FIELDS = ["authors", "title", "year", "doi", "url"] as const;
export type EntryField = (typeof ENTRY_FIELDS)[number];

/** The paper's own identity, the checks that run and the fields every entry must hold. */
export type Bibliography = { title: string; authors: string[] | null; identifiers: string[]; checks: BibliographyCheck[]; requiredFields: EntryField[] };

const DEFAULT_REQUIRED_FIELDS: readonly EntryField[] = ["title", "year"];

/** A failed check as the norm layer reports it. */
export type BibliographyViolation = { subject: string; detail: string; sites: number[]; nodes: string[] };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function listOf<Held extends string>(value: unknown, allowed: readonly Held[] | null): Held[] | null {
  if (!Array.isArray(value) || !value.every(isText)) return null;
  if (allowed !== null && !value.every((item) => (allowed as readonly string[]).includes(item))) return null;
  return [...value] as Held[];
}

/** `norms.bibliography` read, or why it is malformed. */
export function readBibliography(json: unknown): { ok: true; bibliography: Bibliography } | { ok: false; detail: string } {
  const shape = `an object with a non-empty title and, optionally, authors and identifiers (lists of text), checks (of ${BIBLIOGRAPHY_CHECKS.join(", ")}) and required_fields (of ${ENTRY_FIELDS.join(", ")})`;
  const malformed = { ok: false as const, detail: `must be ${shape}, got ${JSON.stringify(json)}` };
  if (!isObject(json) || !isText(json.title)) return malformed;
  const authors = json.authors === undefined ? null : listOf(json.authors, null);
  const identifiers = json.identifiers === undefined ? [] : listOf(json.identifiers, null);
  const checks = json.checks === undefined ? [...BIBLIOGRAPHY_CHECKS] : listOf(json.checks, BIBLIOGRAPHY_CHECKS);
  const requiredFields = json.required_fields === undefined ? [...DEFAULT_REQUIRED_FIELDS] : listOf(json.required_fields, ENTRY_FIELDS);
  if ((json.authors !== undefined && authors === null) || identifiers === null || checks === null || requiredFields === null) return malformed;
  return { ok: true, bibliography: { title: json.title, authors, identifiers, checks, requiredFields } };
}

/** A title as compared: lower case, punctuation dropped, spaces collapsed. */
export function foldTitle(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const DOI = /\b10\.\d{4,9}\/[^\s"<>]+/gi;
const ARXIV = /(?:arxiv:\s*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5})(?:v\d+)?/gi;
const URL = /\bhttps?:\/\/[^\s<>]+/gi;
const APA_YEAR = /\((?:(?:1[5-9]|20)\d{2}[a-z]?|n\.d\.)(?:,[^)]*)?\)\.?/;
const YEAR = /(?<![\p{L}\p{N}.\/])(?:1[5-9]|20)\d{2}[a-z]?(?![\p{N}\/]|\.\d)/u;
const QUOTED_TITLE = /["“]([^"”]+?)[,.]?["”]/;
const TITLE_END = /[.?!](?=\s|$)/;

const doiOf = (text: string) => text.replace(/[.,;)\]]+$/, "").toLowerCase();

/** The identifiers an entry carries: its DOIs and arXiv ids, normalized. */
function identifiersIn(text: string): string[] {
  const dois = [...text.matchAll(DOI)].map((match) => `doi:${doiOf(match[0])}`);
  const arxiv = [...text.matchAll(ARXIV)].map((match) => `arxiv:${match[1]}`);
  return [...new Set([...dois, ...arxiv])];
}

/** One of the paper's own identifiers as an entry's are compared: a DOI with any prefix, or an arXiv id without its version. */
function normalizedIdentifier(identifier: string): string {
  const doi = new RegExp(DOI.source, "i").exec(identifier);
  if (doi) return `doi:${doiOf(doi[0])}`;
  const arxiv = /(\d{4}\.\d{4,5})(?:v\d+)?/.exec(identifier);
  return arxiv ? `arxiv:${arxiv[1]}` : identifier.trim().toLowerCase();
}

type Entry = { reference: Reference; name: string; title: string | null; fields: Set<EntryField>; identifiers: string[] };

function entryOf(reference: Reference): Entry {
  const text = reference.text;
  const fields = new Set<EntryField>();
  const identifiers = identifiersIn(text);
  if (identifiers.some((identifier) => identifier.startsWith("doi:"))) fields.add("doi");
  if (new RegExp(URL.source, "i").test(text)) fields.add("url");
  const plain = text.replace(URL, " ").replace(DOI, " ").replace(ARXIV, " ");
  let title: string | null = null;
  let before = "";
  const quoted = QUOTED_TITLE.exec(plain);
  const apa = APA_YEAR.exec(plain);
  if (quoted) {
    title = quoted[1]!.trim();
    before = plain.slice(0, quoted.index);
  } else if (apa) {
    const rest = plain.slice(apa.index + apa[0].length).trimStart();
    const end = TITLE_END.exec(rest);
    title = (end ? rest.slice(0, end.index) : rest).trim();
    before = plain.slice(0, apa.index);
  }
  if (title !== null && foldTitle(title) === "") title = null;
  if (title !== null) fields.add("title");
  if (/[\p{L}]/u.test(before)) fields.add("authors");
  if ((apa && !apa[0].includes("n.d.")) || YEAR.test(plain)) fields.add("year");
  return { reference, name: `[${reference.number}]`, title, fields, identifiers };
}

const wholeWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu");

function selfEntries(entries: readonly Entry[], bibliography: Bibliography, cited: ReadonlySet<number>): BibliographyViolation[] {
  const own = foldTitle(bibliography.title);
  const ownIdentifiers = new Set(bibliography.identifiers.map(normalizedIdentifier));
  return entries.flatMap((entry) => {
    const identifier = entry.identifiers.find((held) => ownIdentifiers.has(held));
    const byAuthor = bibliography.authors === null || bibliography.authors.some((author) => wholeWord(author).test(entry.reference.text));
    const byTitle = entry.title !== null && foldTitle(entry.title) === own && byAuthor;
    if (identifier === undefined && !byTitle) return [];
    const why = identifier !== undefined ? `carries the paper's own identifier ${identifier}` : `has the paper's own title "${bibliography.title}"`;
    const use = cited.has(entry.reference.number) ? "is cited as another work" : "is listed as another work";
    return [{ subject: entry.name, detail: `the reference ${entry.name} ${why}, so the paper ${use}`, sites: [entry.reference.line], nodes: [] }];
  });
}

function duplicateEntries(entries: readonly Entry[]): BibliographyViolation[] {
  const firstBy = new Map<string, Entry>();
  const violations: BibliographyViolation[] = [];
  for (const entry of entries) {
    const keys = [...(entry.title === null ? [] : [`title:${foldTitle(entry.title)}`]), ...entry.identifiers];
    const earlier = keys.map((key) => ({ key, entry: firstBy.get(key) })).find((held) => held.entry !== undefined);
    for (const key of keys) if (!firstBy.has(key)) firstBy.set(key, entry);
    if (earlier === undefined) continue;
    const shared = earlier.key.startsWith("title:") ? `the title "${entry.title}"` : `the identifier ${earlier.key}`;
    violations.push({ subject: entry.name, detail: `the reference ${entry.name} has ${shared}, as ${earlier.entry!.name} does: one work is listed twice`, sites: [entry.reference.line], nodes: [] });
  }
  return violations;
}

function uncitedEntries(entries: readonly Entry[], cited: ReadonlySet<number>): BibliographyViolation[] {
  return entries.filter((entry) => !cited.has(entry.reference.number)).map((entry) => ({ subject: entry.name, detail: `the reference ${entry.name} is never cited`, sites: [entry.reference.line], nodes: [] }));
}

function missingFields(entries: readonly Entry[], required: readonly EntryField[]): BibliographyViolation[] {
  return entries.flatMap((entry) => {
    const missing = required.filter((field) => !entry.fields.has(field));
    if (missing.length === 0) return [];
    return [{ subject: entry.name, detail: `the reference ${entry.name} has no ${missing.join(", ")}, which norms.bibliography requires of every entry`, sites: [entry.reference.line], nodes: [] }];
  });
}

/** One bibliography check's violations over the document's reference list, or why it is skipped. */
export function checkBibliography(check: BibliographyCheck, document: DocumentGraph, bibliography: Bibliography): { violations: BibliographyViolation[] } | { skipped: string } {
  if (!bibliography.checks.includes(check)) return { skipped: `norms.bibliography.checks does not list ${check}` };
  const entries = document.references.map(entryOf);
  const cited = new Set(document.citations.flatMap((citation) => citation.numbers));
  switch (check) {
    case "self_entry":
      return { violations: selfEntries(entries, bibliography, cited) };
    case "duplicate_entry":
      return { violations: duplicateEntries(entries) };
    case "uncited_entry":
      return { violations: uncitedEntries(entries, cited) };
    case "missing_field":
      return { violations: missingFields(entries, bibliography.requiredFields) };
  }
}
