// The review report (PAPER_REVIEW.md section 2's chart, and section 6): Markdown, so it renders on
// GitHub. A header with the commit, the paper and the counts; the registry's coverage; each claim's final verdict, its reason
// chain, its tagged sentences with their statuses and the written numbers that matched its operands; the defeaters the reviewing agent raised, apart; the findings by layer; the skipped norms and
// the overridden findings; and the judgment items, listed and counted, never judged. Same input, same bytes.
import { compareText } from "./findings.ts";
import type { SkippedNorm } from "./norms.ts";
import type { AnsweredDefeater, UnansweredDefeater } from "./propagation.ts";
import type { DefeaterRaiser } from "./registry.ts";
import { type ClaimReview, type ClaimStatus, type CoverageCount, type JudgmentItem, type LayeredFinding, LAYERS, type OverriddenFinding, type PaperEvaluateSummary } from "./review-model.ts";

export type ReportInput = {
  summary: PaperEvaluateSummary;
  claims: readonly ClaimReview[];
  findings: readonly LayeredFinding[];
  skipped: readonly SkippedNorm[];
  overridden: readonly OverriddenFinding[];
  judgment: readonly JudgmentItem[];
};

export const STATUS_WORDS: Record<ClaimStatus, string> = {
  supported_accepted: "supported and accepted",
  supported_not_accepted: "supported but not accepted",
  refuted: "refuted",
  untested: "untested",
};

/** Text for one cell of a Markdown table: one line, its pipes escaped. */
const cell = (text: string) => text.replace(/\s*\n\s*/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
/** A line of the paper, or `file:line` when a LaTeX paper's included file holds it. */
export const at = (site: { line: number; file?: string }) => (site.file === undefined ? String(site.line) : `${site.file}:${site.line}`);
/** Lines of the paper; `files`, when given, names the file of each, and those other than `paper` are written `file:line`. */
export const lines = (sites: { lines: readonly number[]; files?: readonly string[] }, paper: string) =>
  sites.lines.length === 0 ? "-" : sites.lines.map((line, index) => at({ line, file: sites.files?.[index] === paper ? undefined : sites.files?.[index] })).join(", ");
const listed = (items: readonly string[]) => (items.length === 0 ? "none" : items.map((item) => `\`${item}\``).join(", "));

function header(summary: PaperEvaluateSummary): string[] {
  const verdicts = (Object.keys(STATUS_WORDS) as ClaimStatus[]).map((status) => `${summary.verdicts[status]} ${STATUS_WORDS[status]}`).join(", ");
  const findings = LAYERS.map((layer) => `${summary.findings[layer]} ${layer}`).join(", ");
  return [
    `# Paper review: ${summary.paper}`,
    "",
    `- Commit: \`${summary.commit}\``,
    `- Paper: \`${summary.paper}\``,
    `- Registry: \`${summary.registry}\`, version ${summary.registryVersion ?? "not read"}`,
    `- Data files: ${listed(summary.dataFiles)}`,
    `- Claims: ${summary.verdicts.supported_accepted + summary.verdicts.supported_not_accepted + summary.verdicts.refuted + summary.verdicts.untested} (${verdicts})`,
    `- Findings: ${findings}`,
    `- Norms skipped: ${summary.norms.skipped.length}; findings overridden: ${summary.norms.overridden}`,
    `- Judgment items: ${summary.judgmentItems}`,
    `- Defeaters: ${summary.defeaters.raisedByAuthor} raised by the author, ${summary.defeaters.raisedByAgent} raised by the agent`,
  ];
}

function sinceSection(summary: PaperEvaluateSummary): string[] {
  if (summary.since === null) return [];
  const { commit, changed, added, removed } = summary.since;
  return ["", `## Changed since \`${commit}\``, "", `- Changed: ${listed(changed)}`, `- Added: ${listed(added)}`, `- Removed: ${listed(removed)}`];
}

function coverageSection(summary: PaperEvaluateSummary): string[] {
  const { coverage } = summary;
  const line = (label: string, counted: CoverageCount) => `- ${label}: ${counted.count} (${listed(counted.ids)})`;
  const out = ["", "## Registry coverage", ""];
  for (const kind of Object.keys(coverage.claimsByKind) as (keyof typeof coverage.claimsByKind)[]) out.push(line(`Claims of kind ${kind}`, coverage.claimsByKind[kind]));
  out.push(
    line("Claims with sub-claims", coverage.withSubClaims),
    line("Claims naming no defeater", coverage.withoutDefeaters),
    line("Defeaters", coverage.defeaters),
    line("Defeaters raised by the author", coverage.defeatersRaisedByAuthor),
    line("Defeaters raised by the agent, a model's judgment", coverage.defeatersRaisedByAgent),
    line("Defeaters naming a claim in answeredBy, not judged here", coverage.defeatersNamingAnsweredBy),
    line("Defeaters answered by a decision", coverage.defeatersAnsweredByDecision),
    line("Defeaters responded to, still open", coverage.defeatersResponded),
    line("Defeaters open", coverage.defeatersOpen),
    line("Evidence with no label", coverage.unlabelledEvidence),
    line("Claims tagged on no sentence", coverage.taggedOnNoSentence),
    line("Claims tagged on several sentences", coverage.taggedOnSeveralSentences),
    line("Superlatives with no over, their groups not derived from the data", coverage.superlativesWithoutOver),
    line("Sentences verified", coverage.sentencesVerified),
    line("Sentences mismatched", coverage.sentencesMismatched),
    line("Sentences unverified", coverage.sentencesUnverified),
    line("Stale confirmations", coverage.staleConfirmations),
  );
  if (coverage.noNumberCompared !== undefined) out.push(line("Claims with no written number compared", coverage.noNumberCompared));
  out.push(
    line("Comparison claims naming no varies", coverage.comparisonsWithoutVaries),
    line(`Comparison claims unchecked, ${coverage.comparisonsWithoutFactors.declared ? "norms.factors declared" : "no norms.factors declared"}`, coverage.comparisonsWithoutFactors),
    line(`Defined terms${coverage.terms.declared ? "" : ", none declared"}`, coverage.terms),
    line(`Claims labelled planned or exploratory naming no analysis, ${coverage.labelledWithoutAnalysis.declared ? "norms.analyses declared" : "no norms.analyses declared"}`, coverage.labelledWithoutAnalysis),
  );
  out.push(`- Thresholds to confirm: ${coverage.thresholdsToConfirm.count}`);
  for (const bound of coverage.thresholdsToConfirm.bounds) out.push(`  - \`${bound.claim}\`: ${bound.op} ${bound.field} ${bound.value}`);
  return out;
}

const unansweredText = (defeater: UnansweredDefeater) => `${defeater.reason}${defeater.response === null ? "" : `; response: ${defeater.response.replace(/\s*\n\s*/g, " ")}`}`;
const answersOf = (defeater: AnsweredDefeater) => [
  ...(defeater.answeredBy === null ? [] : [`by the claim ${defeater.answeredBy}`]),
  ...(defeater.decision === null ? [] : [`by a decision of ${defeater.decision.by} on ${defeater.decision.on}: ${defeater.decision.text.replace(/\s*\n\s*/g, " ")}`]),
];

function claimSection(claim: ClaimReview): string[] {
  const out = ["", `### ${claim.id}: ${STATUS_WORDS[claim.status]}`, "", "Reason chain:", ""];
  for (const link of claim.chain) out.push(`- ${link.claim} (${link.verdict}): ${link.reasons.join("; ")}`);
  const byAgent = (defeater: { raisedBy: DefeaterRaiser | null }) => defeater.raisedBy === "agent";
  for (const [title, held] of [
    ["Unanswered defeaters", claim.unansweredDefeaters.filter((defeater) => !byAgent(defeater))],
    ["Unanswered defeaters raised by the agent", claim.unansweredDefeaters.filter(byAgent)],
  ] as const) {
    if (held.length === 0) continue;
    out.push("", `${title}:`, "");
    for (const defeater of held) out.push(`- ${defeater.id}${defeater.claim === claim.id ? "" : ` on ${defeater.claim}`} (${defeater.state}): ${unansweredText(defeater)}`);
  }
  for (const [title, held] of [
    ["Answered defeaters", claim.answeredDefeaters.filter((defeater) => !byAgent(defeater))],
    ["Answered defeaters raised by the agent", claim.answeredDefeaters.filter(byAgent)],
  ] as const) {
    if (held.length === 0) continue;
    out.push("", `${title}:`, "");
    for (const defeater of held) out.push(`- ${defeater.id}: answered ${answersOf(defeater).join("; and ")}`);
  }
  out.push("", "Sentences:", "");
  if (claim.sentences.length === 0) out.push("- none tagged");
  for (const sentence of claim.sentences) out.push(`- Line ${at(sentence)} (${sentence.status}): ${sentence.text.replace(/\s*\n\s*/g, " ")}; ${sentence.reason}`);
  const beneath = claim.sentencesNotVerified.filter((sentence) => sentence.claim !== claim.id);
  if (beneath.length > 0) {
    out.push("", "Sentences not verified beneath it:", "");
    for (const sentence of beneath) out.push(`- Line ${at(sentence)} on ${sentence.claim} (${sentence.status}): ${sentence.reason}`);
  }
  if (claim.wrongNumbers.length > 0) {
    out.push("", "Numbers written wrong, on it or beneath it:", "");
    for (const wrong of claim.wrongNumbers) out.push(`- Line ${at(wrong)} on ${wrong.claim}: writes ${wrong.text}, but ${wrong.operand} is ${wrong.value}`);
  }
  if (claim.staleConfirmations.length > 0) {
    out.push("", "Stale confirmations:", "");
    for (const confirmation of claim.staleConfirmations) out.push(`- by ${confirmation.by} on ${confirmation.on}, of a sentence no longer tagged: ${confirmation.sentence.replace(/\s*\n\s*/g, " ")}`);
  }
  out.push("");
  if (claim.numbers.length === 0) out.push("Written numbers: none matched an operand.");
  else {
    out.push("Written numbers:", "");
    for (const match of claim.numbers) out.push(`- Line ${at(match)}: ${match.text} matched ${match.operands.join(", ")}`);
  }
  return out;
}

/** The defeaters the reviewing agent raised, each once on the claim it sits on: a model's judgment, apart from code's findings (section 10.12). */
function agentDefeaterSection(claims: readonly ClaimReview[], summary: PaperEvaluateSummary): string[] {
  const out = ["", `## Defeaters raised by the agent (${summary.defeaters.raisedByAgent})`, "", "A model's judgment, not a finding of code: each is a doubt the reviewing agent raised, and it repeats only while the registry holds it.", ""];
  const held = claims.flatMap((claim) => [
    ...claim.unansweredDefeaters.filter((defeater) => defeater.raisedBy === "agent" && defeater.claim === claim.id).map((defeater) => ({ id: defeater.id, text: `- ${defeater.id} on ${claim.id} (${defeater.state}): ${unansweredText(defeater)}` })),
    ...claim.answeredDefeaters.filter((defeater) => defeater.raisedBy === "agent").map((defeater) => ({ id: defeater.id, text: `- ${defeater.id} on ${claim.id} (answered): ${answersOf(defeater).join("; and ")}` })),
  ]);
  if (held.length === 0) out.push("None.");
  for (const { text } of held.sort((a, b) => compareText(a.id, b.id) || compareText(a.text, b.text))) out.push(text);
  return out;
}

function findingSection(findings: readonly LayeredFinding[], paper: string): string[] {
  const out = ["", "## Findings"];
  for (const layer of LAYERS) {
    // An untagged claim sentence is a judgment item: it is listed there, not judged here.
    const held = findings.filter((finding) => finding.layer === layer && finding.type !== "untagged_claim_sentence");
    out.push("", `### ${layer[0]!.toUpperCase()}${layer.slice(1)}`, "");
    if (held.length === 0) {
      out.push("None.");
      continue;
    }
    out.push("| Type | Subject | Detail | Line |", "|---|---|---|---|");
    for (const finding of held) out.push(`| ${cell(finding.type)} | ${cell(finding.subject)} | ${cell(finding.detail)} | ${lines(finding, paper)} |`);
  }
  return out;
}

function normSection(skipped: readonly SkippedNorm[], overridden: readonly OverriddenFinding[], paper: string): string[] {
  const out = ["", "## Norms skipped", ""];
  if (skipped.length === 0) out.push("None.");
  for (const norm of skipped) out.push(`- ${norm.norm} (${norm.source}, ${norm.kind}): ${norm.reason}`);
  out.push("", "## Findings overridden", "");
  if (overridden.length === 0) out.push("None.");
  for (const finding of overridden) out.push(`- ${finding.norm} on "${finding.subject}" (line ${lines(finding, paper)}), overridden by ${finding.overriddenBy}: ${finding.detail}`);
  return out;
}

function judgmentSection(items: readonly JudgmentItem[]): string[] {
  const out = ["", `## Judgment items (${items.length})`, "", "Untagged sentences holding a claim marker, and tagged sentences a person must confirm: counted, not judged.", ""];
  if (items.length === 0) out.push("None.");
  for (const item of items) out.push(item.kind === "unverified_sentence" ? `- Line ${at(item)}, to confirm: ${item.text} (${item.detail})` : `- Line ${at(item)}: ${item.text}`);
  return out;
}

export function renderReport(input: ReportInput): string {
  const claims = ["", "## Claims"];
  if (input.claims.length === 0) claims.push("", "None.");
  for (const claim of input.claims) claims.push(...claimSection(claim));
  return `${[...header(input.summary), ...sinceSection(input.summary), ...coverageSection(input.summary), ...claims, ...agentDefeaterSection(input.claims, input.summary), ...findingSection(input.findings, input.summary.paper), ...normSection(input.skipped, input.overridden, input.summary.paper), ...judgmentSection(input.judgment)].join("\n")}\n`;
}
