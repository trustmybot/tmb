// The comparison of one paper's review at two commits (PAPER_REVIEW.md section 7): the claims added,
// removed, changed and unchanged, each changed claim's differing parts before and after, the claims
// whose final verdict or acceptance flipped, the argument graph's nodes and edges added and removed,
// and the findings that appeared or went away. Pure, sorted, the same bytes for the same input.
import { predicateOperands } from "./coverage.ts";
import { compareText } from "./findings.ts";
import { canonical, EDGE_KINDS, type GraphEdge, NODE_KINDS } from "./graph.ts";
import type { SentenceStatusOf } from "./propagation.ts";
import type { RegistryEntry } from "./registry.ts";
import { at, lines } from "./report.ts";
import {
  type Change,
  type ClaimChange,
  type ClaimFlip,
  type ClaimReview,
  type ComparedSide,
  type ComparisonCounts,
  type DefeaterChange,
  type FieldChange,
  type GraphNodeId,
  type LayeredFinding,
  LAYERS,
  type OperandChange,
  type OperandValue,
  type PaperComparison,
} from "./review-model.ts";

/** The files of an out folder that the command line reads back. */
export const VERDICTS_FILE = "verdicts.json";
export const COMPARISON_FILE = "comparison.json";

const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const changeOf = <T>(before: T, after: T): Change<T> | null => (same(before, after) ? null : { before, after });

/** What `after` holds beyond `before` and what `before` holds beyond `after`, matched by key, counting repeats. */
function difference<T>(before: readonly T[], after: readonly T[], key: (item: T) => string): { added: T[]; removed: T[] } {
  const extra = (from: readonly T[], against: readonly T[]) => {
    const left = new Map<string, number>();
    for (const item of against) left.set(key(item), (left.get(key(item)) ?? 0) + 1);
    return from.filter((item) => {
      const count = left.get(key(item)) ?? 0;
      left.set(key(item), count - 1);
      return count <= 0;
    });
  };
  return { added: extra(after, before), removed: extra(before, after) };
}

function entryChanges(before: RegistryEntry | undefined, after: RegistryEntry | undefined): FieldChange[] {
  const fields = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort(compareText);
  return fields.flatMap((field) => {
    const change = changeOf(before?.[field] ?? null, after?.[field] ?? null);
    return change === null ? [] : [{ field, ...change }];
  });
}

const sentenceOrder = (a: SentenceStatusOf, b: SentenceStatusOf) => a.line - b.line || compareText(a.text, b.text) || compareText(a.status, b.status);

function operandValues(side: ComparedSide, entry: RegistryEntry | undefined): Map<string, OperandValue> {
  const values = new Map(side.evidence.map((value): [string, OperandValue] => [value.id, value.resolved ? { value: value.value } : { unresolved: value.reason }]));
  return new Map((entry === undefined ? [] : predicateOperands(entry)).map((operand) => [operand, values.get(operand) ?? { unresolved: "no such evidence" }]));
}

function operandChanges(before: Map<string, OperandValue>, after: Map<string, OperandValue>): OperandChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort(compareText).flatMap((id) => {
    const change = changeOf(before.get(id) ?? null, after.get(id) ?? null);
    return change === null ? [] : [{ id, ...change }];
  });
}

function defeaterStates(review: ClaimReview): Map<string, DefeaterChange["before"]> {
  return new Map([
    ...review.answeredDefeaters.map((defeater) => [defeater.id, "answered"] as const),
    ...review.unansweredDefeaters.filter((defeater) => defeater.claim === review.id).map((defeater) => [defeater.id, defeater.state] as const),
  ]);
}

function defeaterChanges(before: ClaimReview, after: ClaimReview): DefeaterChange[] {
  const was = defeaterStates(before);
  const is = defeaterStates(after);
  return [...new Set([...was.keys(), ...is.keys()])].sort(compareText).flatMap((id) => {
    const change = changeOf(was.get(id) ?? null, is.get(id) ?? null);
    return change === null ? [] : [{ id, ...change }];
  });
}

function subClaimsOf(side: ComparedSide, id: string): string[] {
  return side.registry.claims.filter((claim) => claim.parents.includes(id)).map((claim) => claim.id);
}

function claimChange(before: ComparedSide, after: ComparedSide, was: ClaimReview, is: ClaimReview): ClaimChange | null {
  const entryBefore = before.registry.claims.find((claim) => claim.id === was.id);
  const entryAfter = after.registry.claims.find((claim) => claim.id === is.id);
  const sentences = difference(was.sentences, is.sentences, (sentence) => JSON.stringify([sentence.text, sentence.status]));
  const subs = difference(subClaimsOf(before, was.id), subClaimsOf(after, is.id), (id) => id);
  const ownVerdict = (side: ComparedSide) => side.verdicts.find((verdict) => verdict.id === was.id)?.verdict ?? "untested";
  const change: ClaimChange = {
    id: was.id,
    fingerprint: { before: was.fingerprint, after: is.fingerprint },
    entry: entryChanges(entryBefore, entryAfter),
    sentences: { added: sentences.added.sort(sentenceOrder), removed: sentences.removed.sort(sentenceOrder) },
    operands: operandChanges(operandValues(before, entryBefore), operandValues(after, entryAfter)),
    defeaters: defeaterChanges(was, is),
    subClaims: { added: subs.added.sort(compareText), removed: subs.removed.sort(compareText) },
    verdict: changeOf(ownVerdict(before), ownVerdict(after)),
    finalVerdict: changeOf(was.verdict, is.verdict),
    accepted: changeOf(was.accepted, is.accepted),
  };
  const differs =
    was.fingerprint !== is.fingerprint ||
    change.entry.length > 0 ||
    change.sentences.added.length + change.sentences.removed.length > 0 ||
    change.operands.length > 0 ||
    change.defeaters.length > 0 ||
    change.subClaims.added.length + change.subClaims.removed.length > 0 ||
    change.verdict !== null ||
    change.finalVerdict !== null ||
    change.accepted !== null;
  return differs ? change : null;
}

const nodeOrder = (a: GraphNodeId, b: GraphNodeId) => NODE_KINDS.indexOf(a.kind) - NODE_KINDS.indexOf(b.kind) || compareText(a.id, b.id);
const edgeOrder = (a: GraphEdge, b: GraphEdge) => compareText(a.from, b.from) || compareText(a.to, b.to) || EDGE_KINDS.indexOf(a.kind) - EDGE_KINDS.indexOf(b.kind);
const findingOrder = (a: LayeredFinding, b: LayeredFinding) =>
  LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer) || compareText(a.type, b.type) || compareText(a.subject, b.subject) || compareText(a.detail, b.detail) || compareText(a.lines.join(","), b.lines.join(","));

/** What changed in one paper's review from `before` to `after`. */
export function comparePaperReviews(before: ComparedSide, after: ComparedSide): PaperComparison {
  const was = new Map(before.claims.map((claim) => [claim.id, claim]));
  const is = new Map(after.claims.map((claim) => [claim.id, claim]));
  const kept = [...is.keys()].filter((id) => was.has(id)).sort(compareText);
  const changed: ClaimChange[] = [];
  const unchanged: string[] = [];
  for (const id of kept) {
    const change = claimChange(before, after, was.get(id)!, is.get(id)!);
    if (change === null) unchanged.push(id);
    else changed.push(change);
  }
  const flips: ClaimFlip[] = kept
    .map((id) => ({ id, finalVerdict: { before: was.get(id)!.verdict, after: is.get(id)!.verdict }, accepted: { before: was.get(id)!.accepted, after: is.get(id)!.accepted } }))
    .filter((flip) => flip.finalVerdict.before !== flip.finalVerdict.after || flip.accepted.before !== flip.accepted.after);
  const nodeIds = (side: ComparedSide) => side.graph.nodes.map(({ id, kind }): GraphNodeId => ({ id, kind }));
  const nodes = difference(nodeIds(before), nodeIds(after), (node) => JSON.stringify([node.kind, node.id]));
  const edgeOf = ({ from, to, kind }: GraphEdge): GraphEdge => ({ from, to, kind });
  const edges = difference(before.graph.edges.map(edgeOf), after.graph.edges.map(edgeOf), (edge) => JSON.stringify([edge.from, edge.to, edge.kind]));
  const findings = difference(before.findings, after.findings, (finding) => JSON.stringify([finding.layer, finding.type, finding.subject]));
  return {
    before: { commit: before.commit, paper: before.paper },
    after: { commit: after.commit, paper: after.paper },
    claims: { added: [...is.keys()].filter((id) => !was.has(id)).sort(compareText), removed: [...was.keys()].filter((id) => !is.has(id)).sort(compareText), changed, unchanged },
    flips,
    graph: { nodes: { added: nodes.added.sort(nodeOrder), removed: nodes.removed.sort(nodeOrder) }, edges: { added: edges.added.sort(edgeOrder), removed: edges.removed.sort(edgeOrder) } },
    findings: { appeared: [...findings.added].sort(findingOrder), gone: [...findings.removed].sort(findingOrder) },
  };
}

export function comparisonCounts(comparison: PaperComparison): ComparisonCounts {
  const { claims, graph, findings } = comparison;
  return {
    claims: { added: claims.added.length, removed: claims.removed.length, changed: claims.changed.length, unchanged: claims.unchanged.length },
    flips: comparison.flips.length,
    nodes: { added: graph.nodes.added.length, removed: graph.nodes.removed.length },
    edges: { added: graph.edges.added.length, removed: graph.edges.removed.length },
    findings: { appeared: findings.appeared.length, gone: findings.gone.length },
  };
}

// --- comparison.md -----------------------------------------------------------------------------

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ");
const cell = (text: string) => oneLine(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
/** Inline code that stays one span whatever backticks the text holds. */
const code = (text: string) => {
  const fence = "`".repeat(Math.max(0, ...[...oneLine(text).matchAll(/`+/g)].map((run) => run[0].length)) + 1);
  return fence.length > 1 ? `${fence} ${oneLine(text)} ${fence}` : `\`${oneLine(text)}\``;
};
const listed = (ids: readonly string[]) => (ids.length === 0 ? "none" : ids.map(code).join(", "));
const yesNo = (accepted: boolean) => (accepted ? "accepted" : "not accepted");
const valueText = (value: unknown) => (value === null ? "absent" : code(JSON.stringify(canonical(value))));
const operandText = (value: OperandValue | null) => (value === null ? "not an operand" : "value" in value ? String(value.value) : `unresolved (${oneLine(value.unresolved)})`);
const arrow = <T>(change: Change<T>, show: (value: T) => string) => `${show(change.before)} → ${show(change.after)}`;

function changedSection(change: ClaimChange): string[] {
  const out = ["", `### ${change.id}`, ""];
  if (change.finalVerdict !== null) out.push(`- Final verdict: ${arrow(change.finalVerdict, String)}`);
  if (change.accepted !== null) out.push(`- Acceptance: ${arrow(change.accepted, yesNo)}`);
  if (change.verdict !== null) out.push(`- Own verdict: ${arrow(change.verdict, String)}`);
  for (const field of change.entry) out.push(`- Registry field \`${field.field}\`: ${valueText(field.before)} → ${valueText(field.after)}`);
  for (const sentence of change.sentences.removed) out.push(`- Sentence removed, line ${at(sentence)} (${sentence.status}): ${oneLine(sentence.text)}`);
  for (const sentence of change.sentences.added) out.push(`- Sentence added, line ${at(sentence)} (${sentence.status}): ${oneLine(sentence.text)}`);
  for (const operand of change.operands) out.push(`- Operand ${code(operand.id)}: ${arrow(operand, operandText)}`);
  for (const defeater of change.defeaters) out.push(`- Defeater ${code(defeater.id)}: ${arrow(defeater, (state) => state ?? "not on the claim")}`);
  if (change.subClaims.added.length > 0) out.push(`- Sub-claims added: ${listed(change.subClaims.added)}`);
  if (change.subClaims.removed.length > 0) out.push(`- Sub-claims removed: ${listed(change.subClaims.removed)}`);
  if (change.fingerprint.before !== change.fingerprint.after) out.push(`- Fingerprint: ${arrow(change.fingerprint, (fingerprint) => (fingerprint === null ? "none" : code(fingerprint.slice(0, 12))))}`);
  return out;
}

function findingTable(title: string, findings: readonly LayeredFinding[], paper: string): string[] {
  const out = ["", `### ${title} (${findings.length})`, ""];
  if (findings.length === 0) return [...out, "None."];
  out.push("| Layer | Type | Subject | Detail | Lines |", "|---|---|---|---|---|");
  for (const finding of findings) out.push(`| ${finding.layer} | ${cell(finding.type)} | ${cell(finding.subject)} | ${cell(finding.detail)} | ${lines(finding, paper)} |`);
  return out;
}

/** comparison.md: the flips first, then the claims, the argument graph and the findings, as Markdown that renders on GitHub. */
export function renderComparison(comparison: PaperComparison): string {
  const counts = comparisonCounts(comparison);
  const { before, after, claims, graph, findings } = comparison;
  const out = [
    `# Paper comparison: ${after.paper}`,
    "",
    `- Base: \`${before.commit}\`, paper \`${before.paper}\``,
    `- Compared: \`${after.commit}\`, paper \`${after.paper}\``,
    `- Claims: ${counts.claims.added} added, ${counts.claims.removed} removed, ${counts.claims.changed} changed, ${counts.claims.unchanged} unchanged`,
    `- Flips: ${counts.flips}`,
    `- Argument graph: ${counts.nodes.added} nodes added, ${counts.nodes.removed} removed; ${counts.edges.added} edges added, ${counts.edges.removed} removed`,
    `- Findings: ${counts.findings.appeared} appeared, ${counts.findings.gone} gone`,
    "",
    `## Flips (${counts.flips})`,
    "",
  ];
  if (comparison.flips.length === 0) out.push("None.");
  for (const flip of comparison.flips) out.push(`- ${code(flip.id)}: ${arrow(flip.finalVerdict, String)}, ${arrow(flip.accepted, yesNo)}`);
  out.push("", "## Claims", "", `- Added: ${listed(claims.added)}`, `- Removed: ${listed(claims.removed)}`, `- Changed: ${listed(claims.changed.map((change) => change.id))}`, `- Unchanged: ${listed(claims.unchanged)}`);
  if (claims.changed.length > 0) {
    out.push("", "## Changed claims");
    for (const change of claims.changed) out.push(...changedSection(change));
  }
  const nodeLine = (node: GraphNodeId) => `${node.kind} ${code(node.id)}`;
  const edgeLine = (edge: GraphEdge) => `${code(edge.from)} ${edge.kind} ${code(edge.to)}`;
  out.push("", "## Argument graph", "");
  const graphLines = [
    ...graph.nodes.added.map((node) => `- Node added: ${nodeLine(node)}`),
    ...graph.nodes.removed.map((node) => `- Node removed: ${nodeLine(node)}`),
    ...graph.edges.added.map((edge) => `- Edge added: ${edgeLine(edge)}`),
    ...graph.edges.removed.map((edge) => `- Edge removed: ${edgeLine(edge)}`),
  ];
  out.push(...(graphLines.length === 0 ? ["None."] : graphLines));
  out.push("", "## Findings", ...findingTable("Appeared", findings.appeared, after.paper), ...findingTable("Gone", findings.gone, before.paper));
  return `${out.join("\n")}\n`;
}
