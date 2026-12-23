// The norm layer (PAPER_REVIEW.md section 4): the rules a paper must follow, each a plain check over
// the document graph, the argument graph or the propagated verdicts, and an obligation, a prohibition
// or a permission. Every norm but those over verdicts runs on the structural result alone; those over
// verdicts run on the same run's propagated verdicts. When two norms conflict on one text, the written
// precedence decides and the losing finding is kept as overridden.
import { analysisViolations, readPlan } from "./analyses.ts";
import { availabilityViolations, type ReleaseFacts, releaseViolations } from "./artifacts.ts";
import { type ComparisonCheck, describeDifferences, uncontrolledFactorId } from "./comparisons.ts";
import { type BibliographyCheck, checkBibliography } from "./bibliography.ts";
import type { DocumentGraph, Sentence } from "./document.ts";
import { absenceNotEquivalence } from "./equivalence.ts";
import { compareText } from "./findings.ts";
import type { ArgumentGraph } from "./graph.ts";
import { blank, proseOnly } from "./inline.ts";
import type { PropagatedVerdict } from "./propagation.ts";
import type { ClaimRegistry } from "./registry.ts";
import { effectSizes, intervals, type Match, pFormatError, pValues, SMALLEST_EXACT_P, statisticalText, testStatistics } from "./reporting.ts";
import type { NormSetting, NormSettings } from "./settings.ts";

export const NORM_SOURCES = ["venue", "reporting_standard", "preregistration", "project", "argument_graph"] as const;
export type NormSource = (typeof NORM_SOURCES)[number];
export const NORM_KINDS = ["obligation", "prohibition", "permission"] as const;
export type NormKind = (typeof NORM_KINDS)[number];

/** Which source wins when two norms conflict on one text: the earlier. */
export const NORM_PRECEDENCE: readonly NormSource[] = ["venue", "preregistration", "reporting_standard", "project"];

/** A norm's finding: what it fails on, the sentence lines it names and the argument-graph or registry nodes. */
export type NormFinding = { norm: string; source: NormSource; kind: NormKind; subject: string; detail: string; sites: number[]; nodes: string[] };
/** A finding that lost a conflict, with the id of the norm that won it. */
export type OverriddenNormFinding = NormFinding & { overriddenBy: string };
/** A norm that did not run, and why. */
export type SkippedNorm = { norm: string; source: NormSource; kind: NormKind; reason: string };
export type NormCheck = { findings: NormFinding[]; skipped: SkippedNorm[]; overridden: OverriddenNormFinding[] };

/** What checkNorms reads of the structural layer's result and of the semantic layer's. */
export type NormStructure = { document: DocumentGraph; registry: ClaimRegistry; graph: ArgumentGraph };
/** `comparisons` holds the comparison claims checked against norms.factors; left out, none were. */
export type NormEvaluation = { propagation: PropagatedVerdict[]; comparisons?: readonly ComparisonCheck[] };

/**
 * What the handler reads at the commit for the norms that need more than the paper and the registry: the
 * text of norms.analyses' plan file (null when it is not there), whether each artifact path exists, and the
 * paper's files at its release tags. A fact left out was not read, and the norm needing it is skipped.
 */
export type NormFacts = { plan?: string | null; paths?: ReadonlyMap<string, boolean>; releases?: readonly ReleaseFacts[] };

/** A stretch of a sentence's text: the sentence's index and the offsets in its text. */
type Span = { sentence: number; start: number; end: number };
type Violation = { subject: string; detail: string; sites: number[]; nodes: string[]; span?: Span };
/** A norm's outcome: its violations, and the text it relied on to pass, which a conflicting prohibition may not strike. */
type Outcome = { violations: Violation[]; required: Span[] } | { skipped: string };
type StructureContext = NormStructure & { settings: NormSettings; facts: NormFacts };
type VerdictContext = StructureContext & { verdicts: ReadonlyMap<string, PropagatedVerdict>; comparisons: readonly ComparisonCheck[] };

type NormBase = { id: string; source: NormSource; kind: NormKind; settings: readonly NormSetting[] };
export type Norm = NormBase & ({ over: "structure"; check: (context: StructureContext) => Outcome } | { over: "verdicts"; check: (context: VerdictContext) => Outcome });

const TEXT_KINDS: readonly Sentence["kind"][] = ["prose", "heading", "caption", "table"];
const SECTION_NUMBER = /^\s*\d+(?:\.\d+)*\.?\s+/;
const LINK = /\[[^\]]*\]\([^)]*\)/g;
const URL = /\bhttps?:\/\/[^\s)<>\]"'`]+/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const REF_SEGMENTS = ["blob", "tree"];
const BRANCHES = ["main", "master", "dev", "develop"];

/** The outcome words a hypothesis's Results sentence states its result with. */
export const OUTCOME_WORDS = ["supported", "not supported", "rejected", "retained", "confirmed", "met", "missed"] as const;

const ok = (violations: Violation[] = [], required: Span[] = []): Outcome => ({ violations, required });

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wholeWord(text: string, flags: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped(text).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, `gu${flags}`);
}

function spansOf(text: string, pattern: RegExp, sentence: number): Span[] {
  return [...text.matchAll(pattern)].map((match) => ({ sentence, start: match.index, end: match.index + match[0].length }));
}

const titleOf = (title: string) => title.replace(SECTION_NUMBER, "").trim().toLowerCase();

/** The indexes of the sections titled `title`, any case, and the sections nested under them. */
function sectionsTitled(document: DocumentGraph, title: string): Set<number> {
  const held = new Set<number>();
  let level: number | null = null;
  for (const [index, section] of document.sections.entries()) {
    if (level !== null && section.level <= level) level = null;
    if (level === null && titleOf(section.title) === title) level = section.level;
    if (level !== null) held.add(index);
  }
  return held;
}

const textSentences = (document: DocumentGraph) => [...document.sentences.entries()].filter(([, sentence]) => TEXT_KINDS.includes(sentence.kind));

function abstractWordLimit({ document, settings }: StructureContext): Outcome {
  const limit = settings.abstractWordLimit!;
  const index = document.sections.findIndex((section) => titleOf(section.title) === "abstract");
  if (index < 0) return ok([{ subject: "Abstract", detail: `the paper has no section titled Abstract, so its length against the venue's limit of ${limit} words cannot be shown`, sites: [], nodes: [] }]);
  const words = document.sentences.filter((sentence) => sentence.section === index && sentence.kind !== "heading").reduce((count, sentence) => count + sentence.text.split(/\s+/).filter((word) => word !== "").length, 0);
  if (words <= limit) return ok();
  return ok([{ subject: "Abstract", detail: `the abstract has ${words} words, over the venue's limit of ${limit}`, sites: [document.sections[index]!.line], nodes: [] }]);
}

function anonymousAuthors({ document, settings }: StructureContext): Outcome {
  if (!settings.anonymous) return ok();
  if (settings.authorNames === null) return { skipped: "the venue is anonymous but the registry lists no venue.author_names" };
  const violations: Violation[] = [];
  for (const [index, sentence] of textSentences(document)) {
    for (const name of settings.authorNames) {
      for (const span of spansOf(sentence.text, wholeWord(name, ""), index)) {
        violations.push({ subject: name, detail: `the author name ${name} appears in an anonymous submission`, sites: [sentence.line], nodes: [], span });
      }
    }
  }
  return ok(violations);
}

function testsComplete({ document }: StructureContext): Outcome {
  const violations: Violation[] = [];
  const required: Span[] = [];
  const texts = document.sentences.map((sentence) => (TEXT_KINDS.includes(sentence.kind) ? statisticalText(sentence.text) : ""));
  for (const [index, text] of texts.entries()) {
    const tests = testStatistics(text);
    if (tests.length === 0) continue;
    const reach = [index, index + 1].filter((at) => at < texts.length);
    const found = (read: (text: string) => Match[]) => reach.flatMap((at) => read(texts[at]!).map((match) => ({ sentence: at, start: match.start, end: match.end })));
    const parts = { "p value": found(pValues), "effect size": found(effectSizes), interval: found(intervals) };
    const missing = Object.entries(parts).filter(([, spans]) => spans.length === 0).map(([part]) => part);
    const sentence = document.sentences[index]!;
    if (missing.length > 0) {
      const names = [...new Set(tests.map((test) => test.name))].join(", ");
      violations.push({ subject: sentence.text, detail: `the sentence reports a test (${names}) without its ${missing.join(" and ")} in it or the next sentence`, sites: [sentence.line], nodes: [] });
    }
    required.push(...tests.map((test) => ({ sentence: index, start: test.start, end: test.end })), ...Object.values(parts).flat());
  }
  return ok(violations, required);
}

function pFormat(error: "leading_zero" | "below_smallest", detail: (written: string) => string): (context: StructureContext) => Outcome {
  return ({ document }) => {
    const violations: Violation[] = [];
    for (const [index, sentence] of textSentences(document)) {
      for (const p of pValues(statisticalText(sentence.text))) {
        if (pFormatError(p) !== error) continue;
        violations.push({ subject: sentence.text, detail: detail(p.text.replace(/\s+/g, " ")), sites: [sentence.line], nodes: [], span: { sentence: index, start: p.start, end: p.end } });
      }
    }
    return ok(violations);
  };
}

function resultsSentences(document: DocumentGraph): [number, Sentence][] {
  const results = sectionsTitled(document, "results");
  return textSentences(document).filter(([, sentence]) => sentence.section !== null && results.has(sentence.section));
}

function hypothesesReported({ document, settings }: StructureContext): Outcome {
  const violations: Violation[] = [];
  const required: Span[] = [];
  const results = resultsSentences(document);
  const outcome = new RegExp(OUTCOME_WORDS.map((word) => `(?<![\\p{L}\\p{N}])${word.replace(" ", "\\s+")}(?![\\p{L}\\p{N}])`).join("|"), "iu");
  for (const hypothesis of settings.hypotheses!) {
    const mentions = results.map(([index, sentence]) => ({ sentence, spans: spansOf(sentence.text, wholeWord(hypothesis.label, ""), index) })).filter((mention) => mention.spans.length > 0);
    const reported = mentions.filter((mention) => outcome.test(mention.sentence.text));
    if (reported.length > 0) {
      required.push(...reported.flatMap((mention) => mention.spans));
      continue;
    }
    const detail = mentions.length === 0 ? `the pre-registered hypothesis ${hypothesis.label} never appears in the Results section` : `the pre-registered hypothesis ${hypothesis.label} appears in the Results section with no outcome word (${OUTCOME_WORDS.join(", ")})`;
    violations.push({ subject: hypothesis.label, detail, sites: mentions.map((mention) => mention.sentence.line), nodes: [hypothesis.id] });
  }
  return ok(violations, required);
}

function deviationsStated({ document, settings }: StructureContext): Outcome {
  const violations: Violation[] = [];
  const required: Span[] = [];
  const sentences = document.sentences;
  for (const deviation of settings.deviations!) {
    const mentions = textSentences(document).flatMap(([index]) => spansOf(sentences[index]!.text, wholeWord(deviation.text, "i"), index));
    if (mentions.length === 0) {
      violations.push({ subject: deviation.text, detail: `the pre-registration deviation ${deviation.id} ("${deviation.text}") is never stated in the text`, sites: [], nodes: [deviation.id] });
      continue;
    }
    const reasons = mentions.flatMap((mention) => [mention.sentence, mention.sentence + 1].filter((at) => at < sentences.length).flatMap((at) => spansOf(sentences[at]!.text, wholeWord(deviation.reason, "i"), at)));
    if (reasons.length > 0) {
      required.push(...mentions, ...reasons);
      continue;
    }
    const lines = [...new Set(mentions.map((mention) => sentences[mention.sentence]!.line))];
    violations.push({ subject: deviation.text, detail: `the deviation ${deviation.id} is stated without its reason ("${deviation.reason}") in the same sentence or the next`, sites: lines, nodes: [deviation.id] });
  }
  return ok(violations, required);
}

function internalCodes({ document, settings }: StructureContext): Outcome {
  const violations: Violation[] = [];
  for (const [index, sentence] of textSentences(document)) {
    const prose = proseOnly(blank(sentence.text, LINK));
    for (const code of settings.internalCodes!) {
      for (const match of prose.matchAll(new RegExp(code, "g"))) {
        if (match[0] === "") continue;
        violations.push({ subject: match[0], detail: `the internal code ${match[0]} (matching ${code}) appears in prose outside a link or inline code`, sites: [sentence.line], nodes: [], span: { sentence: index, start: match.index, end: match.index + match[0].length } });
      }
    }
  }
  return ok(violations);
}

/** Why a link to an artifact host points at no release tag, or null when it does. */
function releaseLinkError(path: string, tag: RegExp): string | null {
  const segments = path.split(/[/?#]/);
  const at = segments.findIndex((segment) => REF_SEGMENTS.includes(segment));
  const ref = at < 0 ? undefined : segments[at + 1];
  if (ref === undefined || ref === "") return "a path with no blob or tree ref";
  if (BRANCHES.includes(ref)) return `the branch ${ref}`;
  if (!tag.test(ref)) return `the ref ${ref}, which the release tag pattern does not match`;
  return null;
}

function releaseLinks({ document, settings }: StructureContext): Outcome {
  const violations: Violation[] = [];
  const tag = new RegExp(`^(?:${settings.releaseTagPattern})$`);
  const hosts = settings.artifactHosts!.map((host) => host.replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase());
  for (const [index, sentence] of document.sentences.entries()) {
    for (const match of sentence.text.matchAll(URL)) {
      const url = match[0].replace(TRAILING_PUNCTUATION, "");
      const address = url.replace(/^https?:\/\//, "");
      const host = hosts.find((held) => address.toLowerCase() === held || address.toLowerCase().startsWith(`${held}/`));
      if (host === undefined) continue;
      const error = releaseLinkError(address.slice(host.length), tag);
      if (error === null) continue;
      violations.push({ subject: url, detail: `the link to the artifact host ${host} points at ${error}, not a release tag`, sites: [sentence.line], nodes: [], span: { sentence: index, start: match.index, end: match.index + url.length } });
    }
  }
  return ok(violations);
}

function subClaimsOf(registry: ClaimRegistry): Map<string, string[]> {
  const subClaims = new Map<string, string[]>();
  for (const claim of registry.claims) for (const parent of claim.parents) subClaims.set(parent, [...(subClaims.get(parent) ?? []), claim.id]);
  return subClaims;
}

const linesOf = (graph: ArgumentGraph, id: string) => (graph.nodes.find((node) => node.id === id)?.sentences ?? []).map((sentence) => sentence.line);

function claimsHaveEvidence({ graph, registry }: StructureContext): Outcome {
  const claims = graph.nodes.filter((node) => node.kind === "claim");
  const present = new Set(claims.map((node) => node.id));
  const evidenceIds = new Set(graph.nodes.filter((node) => node.kind === "evidence").map((node) => node.id));
  const direct = new Set(graph.edges.filter((edge) => edge.kind === "supports" && evidenceIds.has(edge.from)).map((edge) => edge.to));
  const subClaims = subClaimsOf(registry);
  const memo = new Map<string, boolean>();
  const hasEvidence = (id: string, visiting: Set<string>): boolean => {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return false;
    visiting.add(id);
    const held = direct.has(id) || (subClaims.get(id) ?? []).some((sub) => present.has(sub) && hasEvidence(sub, visiting));
    visiting.delete(id);
    memo.set(id, held);
    return held;
  };
  const violations = claims
    .filter((node) => !hasEvidence(node.id, new Set()))
    .map((node) => ({ subject: node.id, detail: `the claim ${node.id} has no evidence node, directly or through its sub-claims`, sites: linesOf(graph, node.id), nodes: [node.id] }));
  return ok(violations);
}

function recommendationsSupported({ graph, registry, verdicts }: VerdictContext): Outcome {
  const subClaims = subClaimsOf(registry);
  const violations: Violation[] = [];
  for (const node of graph.nodes) {
    if (node.kind !== "claim" || node.entry.kind !== "recommendation") continue;
    const failing = new Map<string, string>();
    const seen = new Set<string>([node.id]);
    const walk = (id: string) => {
      for (const sub of subClaims.get(id) ?? []) {
        if (seen.has(sub)) continue;
        seen.add(sub);
        const verdict = verdicts.get(sub)?.verdict ?? "untested";
        if (verdict !== "supported") failing.set(sub, verdict);
        walk(sub);
      }
    };
    walk(node.id);
    if (failing.size === 0) continue;
    const ids = [...failing.keys()].sort(compareText);
    violations.push({ subject: node.id, detail: `the recommendation ${node.id} rests on ${ids.map((id) => `${id} (${failing.get(id)})`).join(", ")}`, sites: linesOf(graph, node.id), nodes: [node.id, ...ids] });
  }
  return ok(violations);
}

/** Each comparison claim whose conditions differ in a factor outside its varies that its controlledBy does not answer, from the same run's acceptance. */
function comparisonsControlled({ graph, verdicts, comparisons }: VerdictContext): Outcome {
  const violations: Violation[] = [];
  for (const check of comparisons) {
    const unanswered = new Set((verdicts.get(check.claim)?.unansweredDefeaters ?? []).filter((defeater) => defeater.claim === check.claim).map((defeater) => defeater.id));
    const open = check.uncontrolled.filter((difference) => unanswered.has(uncontrolledFactorId(difference.factor)));
    if (open.length === 0) continue;
    const detail = `the claim ${check.claim} compares conditions that also differ in ${describeDifferences(open)}, which its varies does not name and its controlledBy does not answer`;
    violations.push({ subject: check.claim, detail, sites: linesOf(graph, check.claim), nodes: [check.claim] });
  }
  return ok(violations);
}

function bibliographyNorm(check: BibliographyCheck): (context: StructureContext) => Outcome {
  return ({ document, settings }) => {
    const outcome = checkBibliography(check, document, settings.bibliography!);
    return "skipped" in outcome ? outcome : ok(outcome.violations);
  };
}

function analysisLabels({ document, registry, settings, facts }: StructureContext): Outcome {
  const file = settings.analyses!.file;
  if (facts.plan === undefined) return { skipped: `the plan file ${file} was not read` };
  if (facts.plan === null) return ok([{ subject: file, detail: `the plan file ${file} that norms.analyses names is not at the commit`, sites: [], nodes: [] }]);
  const plan = readPlan(facts.plan, file);
  if (!plan.ok) return ok([{ subject: file, detail: `the plan file ${file} cannot be read: ${plan.reason}`, sites: [], nodes: [] }]);
  return ok(analysisViolations(registry, document, plan.analyses, file));
}

function availability({ document, settings, facts }: StructureContext): Outcome {
  return ok(availabilityViolations(document, settings.artifacts!, facts.paths));
}

function sourceMatchesRelease({ facts }: StructureContext): Outcome {
  if (facts.releases === undefined) return { skipped: "the paper's release was not read" };
  if (facts.releases.length === 0) return { skipped: "no artifact of norms.artifacts whose path is the paper names a release tag" };
  const read = facts.releases.filter((release) => release.atTag !== null);
  if (read.length === 0) return { skipped: `the release tag ${[...new Set(facts.releases.map((release) => release.tag))].join(", ")} is no tag of the repo` };
  return ok(releaseViolations(read));
}

/** Every norm, in source order. */
export const NORMS: readonly Norm[] = [
  { id: "venue.abstract_word_limit", source: "venue", kind: "obligation", settings: ["venue.abstract_word_limit"], over: "structure", check: abstractWordLimit },
  { id: "venue.anonymous_authors", source: "venue", kind: "prohibition", settings: ["venue.anonymous"], over: "structure", check: anonymousAuthors },
  { id: "reporting_standard.test_complete", source: "reporting_standard", kind: "obligation", settings: [], over: "structure", check: testsComplete },
  { id: "reporting_standard.p_leading_zero", source: "reporting_standard", kind: "prohibition", settings: [], over: "structure", check: pFormat("leading_zero", (written) => `the p value ${written} is written with a leading zero; p cannot exceed 1, so APA drops it`) },
  { id: "reporting_standard.p_below_001", source: "reporting_standard", kind: "obligation", settings: [], over: "structure", check: pFormat("below_smallest", (written) => `the p value ${written} is below ${String(SMALLEST_EXACT_P).replace(/^0/, "")}; write it p < .001`) },
  { id: "reporting_standard.bibliography_self_entry", source: "reporting_standard", kind: "prohibition", settings: ["bibliography"], over: "structure", check: bibliographyNorm("self_entry") },
  { id: "reporting_standard.bibliography_duplicate_entry", source: "reporting_standard", kind: "prohibition", settings: ["bibliography"], over: "structure", check: bibliographyNorm("duplicate_entry") },
  { id: "reporting_standard.bibliography_uncited_entry", source: "reporting_standard", kind: "prohibition", settings: ["bibliography"], over: "structure", check: bibliographyNorm("uncited_entry") },
  { id: "reporting_standard.bibliography_missing_field", source: "reporting_standard", kind: "obligation", settings: ["bibliography"], over: "structure", check: bibliographyNorm("missing_field") },
  { id: "reporting_standard.absence_not_equivalence", source: "reporting_standard", kind: "prohibition", settings: [], over: "structure", check: ({ document, registry }) => ok(absenceNotEquivalence(document, registry)) },
  { id: "preregistration.hypotheses_reported", source: "preregistration", kind: "obligation", settings: ["hypotheses"], over: "structure", check: hypothesesReported },
  { id: "preregistration.deviations_stated", source: "preregistration", kind: "obligation", settings: ["deviations"], over: "structure", check: deviationsStated },
  { id: "preregistration.analysis_label_mismatch", source: "preregistration", kind: "obligation", settings: ["analyses"], over: "structure", check: analysisLabels },
  { id: "project.internal_codes", source: "project", kind: "prohibition", settings: ["internal_codes"], over: "structure", check: internalCodes },
  { id: "project.release_links", source: "project", kind: "obligation", settings: ["artifact_hosts", "release_tag_pattern"], over: "structure", check: releaseLinks },
  { id: "project.availability_mismatch", source: "project", kind: "obligation", settings: ["artifacts"], over: "structure", check: availability },
  { id: "project.source_differs_from_release", source: "project", kind: "obligation", settings: ["artifacts"], over: "structure", check: sourceMatchesRelease },
  { id: "argument_graph.claim_evidence", source: "argument_graph", kind: "obligation", settings: [], over: "structure", check: claimsHaveEvidence },
  { id: "argument_graph.recommendation_support", source: "argument_graph", kind: "prohibition", settings: [], over: "verdicts", check: recommendationsSupported },
  { id: "argument_graph.uncontrolled_comparison", source: "argument_graph", kind: "obligation", settings: ["factors"], over: "verdicts", check: comparisonsControlled },
];

const SETTING_VALUE: Record<NormSetting, (settings: NormSettings) => unknown> = {
  "venue.abstract_word_limit": (settings) => settings.abstractWordLimit,
  "venue.anonymous": (settings) => settings.anonymous,
  "venue.author_names": (settings) => settings.authorNames,
  hypotheses: (settings) => settings.hypotheses,
  deviations: (settings) => settings.deviations,
  internal_codes: (settings) => settings.internalCodes,
  artifact_hosts: (settings) => settings.artifactHosts,
  release_tag_pattern: (settings) => settings.releaseTagPattern,
  factors: (settings) => settings.factors,
  bibliography: (settings) => settings.bibliography,
  analyses: (settings) => settings.analyses,
  artifacts: (settings) => settings.artifacts,
};

function unsetReason(norm: Norm, settings: NormSettings): string | null {
  const invalid = norm.settings.filter((setting) => settings.invalid.includes(setting));
  if (invalid.length > 0) return `the registry's norm setting ${invalid.join(", ")} is malformed`;
  const missing = norm.settings.filter((setting) => SETTING_VALUE[setting](settings) === null);
  return missing.length > 0 ? `the registry sets no norm setting ${missing.join(", ")}` : null;
}

type Ran = { norm: Norm; outcome: Outcome };

const rank = (norm: Norm) => {
  const at = NORM_PRECEDENCE.indexOf(norm.source);
  return at < 0 ? null : at;
};

function overlaps(a: Span, b: Span): boolean {
  return a.sentence === b.sentence && a.start < b.end && b.start < a.end;
}

function findingOf(norm: Norm, violation: Violation): NormFinding {
  return { norm: norm.id, source: norm.source, kind: norm.kind, subject: violation.subject, detail: violation.detail, sites: [...new Set(violation.sites)].sort((a, b) => a - b), nodes: violation.nodes };
}

/** Settles each conflict: a violation striking text a norm of another source required to pass. */
function settle(ran: readonly Ran[], document: DocumentGraph): { findings: NormFinding[]; overridden: OverriddenNormFinding[] } {
  const findings: NormFinding[] = [];
  const overridden: OverriddenNormFinding[] = [];
  const requirements = ran.flatMap(({ norm, outcome }) => ("required" in outcome ? outcome.required.map((span) => ({ norm, span })) : []));
  for (const { norm, outcome } of ran) {
    if ("skipped" in outcome) continue;
    for (const violation of outcome.violations) {
      const own = rank(norm);
      const conflicts = violation.span === undefined || own === null ? [] : requirements.filter((held) => held.norm.source !== norm.source && rank(held.norm) !== null && overlaps(held.span, violation.span!));
      const winner = conflicts.map((held) => held.norm).sort((a, b) => rank(a)! - rank(b)! || NORMS.indexOf(a) - NORMS.indexOf(b))[0];
      const finding = findingOf(norm, violation);
      if (winner && rank(winner)! < own!) {
        overridden.push({ ...finding, overriddenBy: winner.id });
        continue;
      }
      findings.push(finding);
      for (const loser of new Set(conflicts.map((held) => held.norm))) {
        const sentence = document.sentences[violation.span!.sentence]!;
        const text = sentence.text.slice(violation.span!.start, violation.span!.end);
        overridden.push({
          ...findingOf(loser, { subject: text, detail: `the norm ${loser.id} requires "${text}" here, which ${norm.id} forbids`, sites: [sentence.line], nodes: [] }),
          overriddenBy: norm.id,
        });
      }
    }
  }
  return { findings, overridden };
}

function sorted<Held extends NormFinding>(findings: Held[]): Held[] {
  const order = (finding: NormFinding) => NORMS.findIndex((norm) => norm.id === finding.norm);
  const key = (finding: Held) => JSON.stringify(finding);
  return findings
    .sort((a, b) => order(a) - order(b) || (a.sites[0] ?? -1) - (b.sites[0] ?? -1) || compareText(a.subject, b.subject) || compareText(a.detail, b.detail) || compareText(key(a), key(b)))
    .filter((finding, index, all) => index === 0 || key(finding) !== key(all[index - 1]!));
}

/**
 * Checks every norm: those over the document and argument graphs on the structural result alone, then
 * the norm over verdicts on `evaluation`'s propagated verdicts, with the `facts` the handler read at the commit. Returns the findings, the norms skipped
 * for a missing or malformed setting and the findings overridden by a norm of higher precedence, sorted.
 */
export function checkNorms(structure: NormStructure, evaluation: NormEvaluation, facts: NormFacts = {}): NormCheck {
  const settings = structure.registry.norms;
  const context: StructureContext = { ...structure, settings, facts };
  const verdicts = new Map(evaluation.propagation.map((verdict) => [verdict.id, verdict]));
  const comparisons = evaluation.comparisons ?? [];
  const ran: Ran[] = [];
  for (const phase of ["structure", "verdicts"] as const) {
    for (const norm of NORMS) {
      if (norm.over !== phase) continue;
      const unset = unsetReason(norm, settings);
      if (unset !== null) ran.push({ norm, outcome: { skipped: unset } });
      else if (norm.over === "structure") ran.push({ norm, outcome: norm.check(context) });
      else ran.push({ norm, outcome: norm.check({ ...context, verdicts, comparisons }) });
    }
  }
  const { findings, overridden } = settle(ran, structure.document);
  const skipped = NORMS.flatMap((norm) => {
    const outcome = ran.find((held) => held.norm === norm)!.outcome;
    return "skipped" in outcome ? [{ norm: norm.id, source: norm.source, kind: norm.kind, reason: outcome.skipped }] : [];
  });
  return { findings: sorted(findings), skipped, overridden: sorted(overridden) };
}
