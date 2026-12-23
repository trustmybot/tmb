// A label of pre-registered or exploratory matches the plan (PAPER_REVIEW.md section 10.5). The registry's
// norms.analyses names the committed plan, a CSV or JSON file listing each analysis by id with an optional
// label and whether the plan held it; a claim names its analysis in `analysis` and may assert `planned`.
// A claim's clauses, or else the nearest section heading above them, that call its analysis planned when the
// plan does not hold it, or exploratory when it does, break the rule; so does a `planned` the plan contradicts,
// any sentence calling a plan entry by its label the wrong way, and a planned analysis no sentence names.
// The handler reads the plan at the commit; this module only compares.
import { readCsv } from "./csv.ts";
import type { DocumentGraph } from "./document.ts";
import { compareText } from "./findings.ts";
import { proseOnly, splitClauses } from "./inline.ts";
import { longestPhrases } from "./phrases.ts";
import { ANALYSIS_LABELS, type AnalysisLabel, claimsByClause } from "./prose.ts";
import type { ClaimRegistry, RegistryClaim } from "./registry.ts";

/** An analysis of the plan: its id, the words naming it in the paper, and whether the plan held it. */
export type PlannedAnalysis = { id: string; label: string | null; planned: boolean };
export type PlanRead = { ok: true; analyses: PlannedAnalysis[] } | { ok: false; reason: string };
/** A broken rule: what it is about, why, the source lines it names and the registry nodes. */
export type AnalysisViolation = { subject: string; detail: string; sites: number[]; nodes: string[] };

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function plannedOf(id: string, value: unknown): boolean | string {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value === "boolean") return value;
  const text = String(value).trim().toLowerCase();
  if (text === "" || text === "true") return true;
  if (text === "false") return false;
  return `the analysis ${id} has planned ${JSON.stringify(value)}; write true or false, or leave it blank for true`;
}

function entriesOf(text: string, file: string): { ok: true; entries: Record<string, unknown>[] } | { ok: false; reason: string } {
  if (file.toLowerCase().endsWith(".json")) {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      return { ok: false, reason: `it is not valid JSON: ${(error as Error).message}` };
    }
    const list = Array.isArray(json) ? json : (json as { analyses?: unknown } | null)?.analyses;
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === "object" && entry !== null && !Array.isArray(entry))) return { ok: false, reason: "it is neither a list of analyses nor an object with an analyses list" };
    return { ok: true, entries: list as Record<string, unknown>[] };
  }
  const read = readCsv(text);
  if (!read.ok) return { ok: false, reason: `it is not valid CSV: ${read.reason}` };
  const { header, rows } = read.table;
  if (!header.includes("id")) return { ok: false, reason: `it has no id column; its columns are ${header.join(", ")}` };
  return { ok: true, entries: rows.map((row) => Object.fromEntries(header.map((column, at) => [column, row[at]]))) };
}

/** The plan file's analyses, in written order, or why it cannot be read. */
export function readPlan(text: string, file: string): PlanRead {
  const read = entriesOf(text, file);
  if (!read.ok) return read;
  const analyses: PlannedAnalysis[] = [];
  for (const [position, entry] of read.entries.entries()) {
    if (!isText(entry.id)) return { ok: false, reason: `its analysis ${position + 1} has no id` };
    const id = entry.id.trim();
    if (analyses.some((held) => held.id === id)) return { ok: false, reason: `it lists the analysis ${id} more than once` };
    const planned = plannedOf(id, entry.planned);
    if (typeof planned === "string") return { ok: false, reason: planned };
    analyses.push({ id, label: isText(entry.label) ? entry.label.trim() : null, planned });
  }
  return { ok: true, analyses };
}

type LabelWord = { label: AnalysisLabel; written: string };

function labelWordsIn(text: string): LabelWord[] {
  return longestPhrases(text, ANALYSIS_LABELS, (entry) => entry.phrases).map((match) => ({ label: match.entry.label, written: match.written }));
}

/** Where a claim's sentence calls its analysis: the words of its own clauses, or else of the nearest heading above that holds one. */
type Call = { line: number; sentence: string; words: LabelWord[]; heading: { title: string; line: number } | null };

function headingWords(document: DocumentGraph, section: number | null): { title: string; line: number; words: LabelWord[] } | null {
  let level = Number.POSITIVE_INFINITY;
  for (let at = section ?? -1; at >= 0; at--) {
    const held = document.sections[at]!;
    if (held.level >= level) continue;
    level = held.level;
    const words = labelWordsIn(held.title);
    if (words.length > 0) return { title: held.title, line: held.line, words };
  }
  return null;
}

/** Each tagged sentence's call of each claim's analysis, by claim id; a sentence that calls it nothing is left out. */
export function analysisCalls(document: DocumentGraph): Map<string, Call[]> {
  const calls = new Map<string, Call[]>();
  for (const [index, sentence] of document.sentences.entries()) {
    if (sentence.claims.length === 0) continue;
    const prose = proseOnly(sentence.text);
    const clauses = claimsByClause(sentence.text, document.claimTags.filter((tag) => tag.sentence === index));
    for (const id of new Set(sentence.claims)) {
      const own = clauses.filter((clause) => clause.claims.includes(id)).flatMap((clause) => labelWordsIn(prose.slice(clause.start, clause.end)));
      const heading = own.length > 0 ? null : headingWords(document, sentence.section);
      const words = own.length > 0 ? own : (heading?.words ?? []);
      if (words.length === 0) continue;
      calls.set(id, [...(calls.get(id) ?? []), { line: sentence.line, sentence: sentence.text, words, heading: heading && { title: heading.title, line: heading.line } }]);
    }
  }
  return calls;
}

const analysisOf = (claim: RegistryClaim): string | null => (isText(claim.analysis) ? claim.analysis : null);

/** The claims whose sentences, or the headings above them, call an analysis planned or exploratory and that name no analysis. */
export function claimsLabelledWithoutAnalysis(registry: ClaimRegistry, document: DocumentGraph): string[] {
  const calls = analysisCalls(document);
  return registry.claims.filter((claim) => analysisOf(claim) === null && calls.has(claim.id)).map((claim) => claim.id).sort(compareText);
}

const holds = (inPlan: boolean, id: string, file: string) => (inPlan ? `the plan ${file} holds ${id} as planned` : `the plan ${file} does not hold ${id} as planned`);
const contradicts = (label: AnalysisLabel, inPlan: boolean) => (label === "planned") !== inPlan;

/** Every way the paper's labels and the claims' planned disagree with the plan, and each planned analysis no sentence names. */
export function analysisViolations(registry: ClaimRegistry, document: DocumentGraph, plan: readonly PlannedAnalysis[], file: string): AnalysisViolation[] {
  const entries = new Map(plan.map((analysis) => [analysis.id, analysis]));
  const inPlan = (id: string) => entries.get(id)?.planned === true;
  const calls = analysisCalls(document);
  const violations: AnalysisViolation[] = [];
  const named = new Set<string>();
  const calledOn = new Set<string>();
  for (const claim of registry.claims) {
    const analysis = analysisOf(claim);
    if (analysis === null) continue;
    const tagged = document.sentences.filter((sentence) => sentence.claims.includes(claim.id));
    if (tagged.length > 0) named.add(analysis);
    for (const sentence of tagged) calledOn.add(`${sentence.line}\n${analysis}`);
    if (typeof claim.planned === "boolean" && claim.planned !== inPlan(analysis)) {
      violations.push({ subject: claim.id, detail: `the claim ${claim.id} declares planned: ${claim.planned} for its analysis ${analysis}, but ${holds(inPlan(analysis), analysis, file)}`, sites: tagged.map((sentence) => sentence.line), nodes: [claim.id] });
    }
    for (const call of calls.get(claim.id) ?? []) {
      for (const word of call.words) {
        if (!contradicts(word.label, inPlan(analysis))) continue;
        const where = call.heading === null ? `in the sentence "${call.sentence}" (line ${call.line})` : `in the heading "${call.heading.title}" (line ${call.heading.line}) over the sentence "${call.sentence}" (line ${call.line})`;
        violations.push({ subject: claim.id, detail: `the claim ${claim.id} calls its analysis ${analysis} "${word.written}" ${where}, but ${holds(inPlan(analysis), analysis, file)}`, sites: [call.line], nodes: [claim.id] });
      }
    }
  }
  const labelled = plan.filter((analysis) => analysis.label !== null);
  for (const sentence of document.sentences) {
    if (sentence.kind === "reference") continue;
    const prose = proseOnly(sentence.text);
    for (const clause of splitClauses(prose)) {
      const found = longestPhrases(clause.text, labelled, (analysis) => [analysis.label!]);
      for (const { entry: analysis } of found) {
        named.add(analysis.id);
        if (calledOn.has(`${sentence.line}\n${analysis.id}`)) continue;
        for (const word of labelWordsIn(clause.text).filter((held) => contradicts(held.label, analysis.planned))) {
          violations.push({
            subject: analysis.id,
            detail: `the sentence "${sentence.text}" (line ${sentence.line}) calls the analysis ${analysis.id} (${analysis.label}) "${word.written}", but ${holds(analysis.planned, analysis.id, file)}`,
            sites: [sentence.line],
            nodes: [],
          });
        }
      }
    }
  }
  for (const analysis of plan) {
    if (!analysis.planned || named.has(analysis.id)) continue;
    const label = analysis.label === null ? "" : ` (${analysis.label})`;
    violations.push({ subject: analysis.id, detail: `the plan ${file} holds the analysis ${analysis.id}${label}, but no sentence names it: no claim tagged on a sentence gives it as its analysis, and no sentence holds its label`, sites: [], nodes: [] });
  }
  return violations;
}
