// The review report (PAPER_REVIEW.md section 2's chart, and section 6): Markdown, so it renders on
// GitHub. A header with the commit, the paper and the counts; each claim's final verdict, its reason
// chain and the written numbers that matched its operands; the findings by layer; the skipped norms and
// the overridden findings; and the judgment items, listed and counted, never judged. Same input, same bytes.
import type { SkippedNorm } from "./norms.ts";
import { type ClaimReview, type ClaimStatus, type JudgmentItem, type Layer, type LayeredFinding, LAYERS, type OverriddenFinding, type PaperEvaluateSummary } from "./review-model.ts";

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

/** How the report names each layer. */
const LAYER_WORDS: Record<Layer, string> = { structural: "structural", semantic: "semantic", norm: "reporting guideline" };

/** Text for one cell of a Markdown table: one line, its pipes escaped. */
const cell = (text: string) => text.replace(/\s*\n\s*/g, " ").replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
const lines = (numbers: readonly number[]) => (numbers.length === 0 ? "-" : numbers.join(", "));
const listed = (items: readonly string[]) => (items.length === 0 ? "none" : items.map((item) => `\`${item}\``).join(", "));

function header(summary: PaperEvaluateSummary): string[] {
  const verdicts = (Object.keys(STATUS_WORDS) as ClaimStatus[]).map((status) => `${summary.verdicts[status]} ${STATUS_WORDS[status]}`).join(", ");
  const findings = LAYERS.map((layer) => `${summary.findings[layer]} ${LAYER_WORDS[layer]}`).join(", ");
  return [
    `# Paper review: ${summary.paper}`,
    "",
    `- Commit: \`${summary.commit}\``,
    `- Paper: \`${summary.paper}\``,
    `- Registry: \`${summary.registry}\``,
    `- Data files: ${listed(summary.dataFiles)}`,
    `- Claims: ${summary.verdicts.supported_accepted + summary.verdicts.supported_not_accepted + summary.verdicts.refuted + summary.verdicts.untested} (${verdicts})`,
    `- Findings: ${findings}`,
    `- Reporting guidelines skipped: ${summary.norms.skipped.length}; findings overridden: ${summary.norms.overridden}`,
    `- Judgment items: ${summary.judgmentItems}`,
  ];
}

function sinceSection(summary: PaperEvaluateSummary): string[] {
  if (summary.since === null) return [];
  const { commit, changed, added, removed } = summary.since;
  return ["", `## Changed since \`${commit}\``, "", `- Changed: ${listed(changed)}`, `- Added: ${listed(added)}`, `- Removed: ${listed(removed)}`];
}

function claimSection(claim: ClaimReview): string[] {
  const out = ["", `### ${claim.id}: ${STATUS_WORDS[claim.status]}`, "", "Reason chain:", ""];
  for (const link of claim.chain) out.push(`- ${link.claim} (${link.verdict}): ${link.reasons.join("; ")}`);
  if (claim.unansweredDefeaters.length > 0) {
    out.push("", "Unanswered defeaters:", "");
    for (const defeater of claim.unansweredDefeaters) out.push(`- ${defeater.id}: ${defeater.reason}`);
  }
  out.push("");
  if (claim.numbers.length === 0) out.push("Written numbers: none matched an operand.");
  else {
    out.push("Written numbers:", "");
    for (const match of claim.numbers) out.push(`- Line ${match.line}: ${match.text} matched ${match.operands.join(", ")}`);
  }
  return out;
}

function findingSection(findings: readonly LayeredFinding[]): string[] {
  const out = ["", "## Findings"];
  for (const layer of LAYERS) {
    // An untagged claim sentence is a judgment item: it is listed there, not judged here.
    const held = findings.filter((finding) => finding.layer === layer && finding.type !== "untagged_claim_sentence");
    out.push("", `### ${LAYER_WORDS[layer][0]!.toUpperCase()}${LAYER_WORDS[layer].slice(1)}`, "");
    if (held.length === 0) {
      out.push("None.");
      continue;
    }
    out.push("| Type | Subject | Detail | Line |", "|---|---|---|---|");
    for (const finding of held) out.push(`| ${cell(finding.type)} | ${cell(finding.subject)} | ${cell(finding.detail)} | ${lines(finding.lines)} |`);
  }
  return out;
}

function normSection(skipped: readonly SkippedNorm[], overridden: readonly OverriddenFinding[]): string[] {
  const out = ["", "## Reporting guidelines skipped", ""];
  if (skipped.length === 0) out.push("None.");
  for (const norm of skipped) out.push(`- ${norm.norm} (${norm.source}, ${norm.kind}): ${norm.reason}`);
  out.push("", "## Findings overridden", "");
  if (overridden.length === 0) out.push("None.");
  for (const finding of overridden) out.push(`- ${finding.norm} on "${finding.subject}" (line ${lines(finding.lines)}), overridden by ${finding.overriddenBy}: ${finding.detail}`);
  return out;
}

function judgmentSection(items: readonly JudgmentItem[]): string[] {
  const out = ["", `## Judgment items (${items.length})`, "", "Untagged sentences holding a claim marker: counted, not judged.", ""];
  if (items.length === 0) out.push("None.");
  for (const item of items) out.push(`- Line ${item.line}: ${item.text}`);
  return out;
}

export function renderReport(input: ReportInput): string {
  const claims = ["", "## Claims"];
  if (input.claims.length === 0) claims.push("", "None.");
  for (const claim of input.claims) claims.push(...claimSection(claim));
  return `${[...header(input.summary), ...sinceSection(input.summary), ...claims, ...findingSection(input.findings), ...normSection(input.skipped, input.overridden), ...judgmentSection(input.judgment)].join("\n")}\n`;
}
