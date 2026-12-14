// The paper review at one commit (PAPER_REVIEW.md sections 1, 2 and 7): reads the paper, its claim
// registry and its data through git, never the working tree, runs the layers in the order section 2
// sets and gives the files the paper_scan and paper_evaluate tools write. No model is called, and the
// same commit and inputs give the same bytes.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HandlerError } from "../platform/index.ts";
import { type CommitTree, type Finding as MechanicalFinding, outFolderIn, readCommitTree, readFilesAt, type RulesRecord, scanRules, type ToolCatalog } from "../rules/index.ts";
import type { DocumentGraph } from "./document.ts";
import { compareText, type Finding as StructuralFinding } from "./findings.ts";
import { claimChanges, claimFingerprints, predicateOperands } from "./fingerprint.ts";
import { type ArgumentGraph, serializeArgumentGraph } from "./graph.ts";
import { checkNorms, type NormCheck, NORMS, type NormSource } from "./norms.ts";
import type { ChainLink, Verdict } from "./propagation.ts";
import type { NumberMatch } from "./prose.ts";
import type { ClaimRegistry } from "./registry.ts";
import { renderReport } from "./report.ts";
import { CLAIM_STATUSES, type ClaimReview, type ClaimStatus, type JudgmentItem, type Layer, type LayeredFinding, LAYERS, MECHANICAL_TYPES, type OverriddenFinding, type PaperEvaluateSummary, type PaperScanSummary } from "./review-model.ts";
import { reviewStructure } from "./review.ts";
import { evaluateClaims } from "./semantic.ts";

export const ARGUMENT_GRAPH_FILE = "argument-graph.json";
export const FINDINGS_FILE = "findings.jsonl";
export const SUMMARY_FILE = "summary.json";
export const VERDICTS_FILE = "verdicts.json";
export const REPORT_FILE = "report.md";
const DEFAULT_OUT = ".tmb/paper-review/<commit>/";

export type PaperReviewInput = {
  dir: string;
  /** The commit, branch or tag to read. */
  commit: string;
  /** The paper's Markdown file, its repo path. */
  paper: string;
  /** The registry's repo path; left out, claims.json in the paper's folder. */
  registry?: string;
  /** The repo path of a rules-scan vocabulary, for retired names. */
  vocabulary?: string;
  /** The folder to write to, from `dir`; left out, .tmb/paper-review/<commit's first 8>/. */
  out?: string;
};

/** paper_evaluate's input: an earlier run's out folder in `since` lists the claims that changed since. */
export type PaperEvaluateInput = PaperReviewInput & { since?: string };

/** What one run writes, by file name in its out folder, and the summary it returns. */
export type PaperReviewResult<Summary> = { summary: Summary; files: Map<string, string> };

/** The rules scan needs a tool catalog and a record; the paper review keeps none of their findings. */
const NO_TOOLS: ToolCatalog = { isToolName: () => false, prefixes: [], inputFields: new Set() };
const NO_RECORD: RulesRecord = { issueOf: () => null, refOf: () => null, closedAt: () => null, entries: () => [], schemaNames: new Set() };

const repoPath = (file: string) => path.posix.normalize(file.replace(/^\.\//, ""));
const jsonl = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

type Read = { tree: CommitTree; paper: string; registry: string; markdown: string; registryJson: { ok: true; value: unknown } | { ok: false; reason: string } };

function readAtCommit(input: PaperReviewInput): Read {
  const tree = readCommitTree(input.dir, input.commit);
  const paper = repoPath(input.paper);
  const registry = repoPath(input.registry ?? path.posix.join(path.posix.dirname(paper), "claims.json"));
  const texts = readFilesAt(input.dir, tree.commit, [paper, registry]);
  const at = tree.commit.slice(0, 8);
  const markdown = texts.get(paper);
  if (markdown === undefined) throw new HandlerError("not_found", `no paper ${paper} at ${at}: give the repo path of a committed Markdown file`);
  const registryText = texts.get(registry);
  if (registryText === undefined) throw new HandlerError("not_found", `no registry ${registry} at ${at}: commit the claim registry, or name it with registry`);
  try {
    return { tree, paper, registry, markdown, registryJson: { ok: true, value: JSON.parse(registryText) } };
  } catch (error) {
    return { tree, paper, registry, markdown, registryJson: { ok: false, reason: (error as Error).message } };
  }
}

type Structure = { document: DocumentGraph; registry: ClaimRegistry; graph: ArgumentGraph; structural: StructuralFinding[] };

function structureOf(read: Read): Structure {
  const review = reviewStructure(read.markdown, read.registryJson.ok ? read.registryJson.value : {});
  if (!review.ok) throw new HandlerError("refused", `the paper ${read.paper} does not parse at line ${review.error.line}: ${review.error.reason}`);
  const unparsed: StructuralFinding[] = read.registryJson.ok ? [] : [{ type: "invalid_registry", subject: "registry", detail: `the registry ${read.registry} is not valid JSON: ${read.registryJson.reason}`, sites: [] }];
  return { document: review.document, registry: review.registry, graph: review.graph, structural: [...unparsed, ...review.findings] };
}

function mechanicalOf(input: PaperReviewInput, read: Read): MechanicalFinding[] {
  const scan = scanRules({ dir: input.dir, commit: read.tree.commit, paths: [read.paper], vocabulary: input.vocabulary, tools: NO_TOOLS, record: NO_RECORD });
  return scan.mechanical.filter((finding) => (MECHANICAL_TYPES as readonly string[]).includes(finding.type));
}

function layered(structure: Structure, mechanical: readonly MechanicalFinding[], semantic: readonly StructuralFinding[], norms: NormCheck): LayeredFinding[] {
  const of = (layer: Layer) => (finding: StructuralFinding) => ({ layer, type: finding.type, subject: finding.subject, detail: finding.detail, lines: finding.sites });
  return [
    ...structure.structural.map(of("structural")),
    ...mechanical.map((finding) => ({ layer: "structural" as const, type: finding.type, subject: finding.subject, detail: finding.detail, lines: finding.sites.map((site) => site.line) })),
    ...semantic.map(of("semantic")),
    ...norms.findings.map((finding) => ({ layer: "norm" as const, type: finding.norm, subject: finding.subject, detail: finding.detail, lines: finding.sites })),
  ];
}

function judgmentItems(structural: readonly StructuralFinding[]): JudgmentItem[] {
  return structural
    .filter((finding) => finding.type === "untagged_claim_sentence")
    .flatMap((finding) => finding.sites.map((line) => ({ line, text: finding.subject, detail: finding.detail })))
    .sort((a, b) => a.line - b.line || compareText(a.text, b.text));
}

function overriddenOf(norms: NormCheck): OverriddenFinding[] {
  return norms.overridden.map((finding) => ({ norm: finding.norm, source: finding.source, subject: finding.subject, detail: finding.detail, lines: finding.sites, overriddenBy: finding.overriddenBy }));
}

function summaryOf(input: PaperReviewInput, read: Read, structure: Structure, findings: readonly LayeredFinding[], norms: NormCheck, items: number): PaperScanSummary {
  const types: Record<string, number> = {};
  for (const finding of findings) types[`${finding.layer}.${finding.type}`] = (types[`${finding.layer}.${finding.type}`] ?? 0) + 1;
  return {
    commit: read.tree.commit,
    committedAt: read.tree.committedAt,
    paper: read.paper,
    registry: read.registry,
    vocabulary: input.vocabulary === undefined ? null : repoPath(input.vocabulary),
    out: input.out ?? path.posix.join(".tmb", "paper-review", read.tree.commit.slice(0, 8)),
    claims: { registered: structure.registry.claims.length, inGraph: structure.graph.nodes.filter((node) => node.kind === "claim").length, leftOut: structure.graph.untested.map((claim) => claim.id) },
    findings: Object.fromEntries(LAYERS.map((layer) => [layer, findings.filter((finding) => finding.layer === layer).length])) as Record<Layer, number>,
    types: Object.fromEntries(Object.entries(types).sort(([a], [b]) => compareText(a, b))),
    norms: { findings: norms.findings.length, skipped: norms.skipped.map((norm) => norm.norm), overridden: norms.overridden.length },
    judgmentItems: items,
  };
}

/** The structural layer, the structural norms and the rules scan's checks on the paper; writes nothing. */
export function scanPaper(input: PaperReviewInput): PaperReviewResult<PaperScanSummary> {
  const read = readAtCommit(input);
  const structure = structureOf(read);
  const mechanical = mechanicalOf(input, read);
  const structural = new Set(NORMS.filter((norm) => norm.over === "structure").map((norm) => norm.id));
  const all = checkNorms(structure, { propagation: [] });
  const norms: NormCheck = {
    findings: all.findings.filter((finding) => structural.has(finding.norm)),
    skipped: all.skipped.filter((norm) => structural.has(norm.norm)),
    overridden: all.overridden.filter((finding) => structural.has(finding.norm)),
  };
  const findings = layered(structure, mechanical, [], norms);
  const summary = summaryOf(input, read, structure, findings, norms, judgmentItems(structure.structural).length);
  const files = new Map([
    [ARGUMENT_GRAPH_FILE, serializeArgumentGraph(structure.graph)],
    [FINDINGS_FILE, jsonl(findings)],
    [SUMMARY_FILE, json(summary)],
  ]);
  return { summary, files };
}

/** The repo path of each data file the registry's evidence queries name, read relative to the paper, by the name the registry gives. */
function dataPaths(paper: string, registry: ClaimRegistry): Map<string, string> {
  const named = new Map<string, string>();
  for (const entry of registry.evidence) {
    const query = entry.query;
    if (typeof query !== "object" || query === null) continue;
    const file = (query as { file?: unknown }).file;
    if (typeof file === "string" && file !== "") named.set(file, path.posix.normalize(path.posix.join(path.posix.dirname(paper), file)));
  }
  return new Map([...named].sort(([a], [b]) => compareText(a, b)));
}

function sinceOf(dir: string, since: string): { out: string; commit: string; fingerprints: Record<string, string> } {
  const file = path.join(outFolderIn(dir, since, DEFAULT_OUT), VERDICTS_FILE);
  if (!existsSync(file)) throw new HandlerError("not_found", `no ${VERDICTS_FILE} in ${since}: give the out folder of an earlier paper_evaluate`);
  let earlier: { commit?: unknown; claims?: unknown };
  try {
    earlier = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new HandlerError("invalid_input", `${since}/${VERDICTS_FILE} is not JSON: run paper_evaluate again for that commit`);
  }
  if (typeof earlier.commit !== "string" || !Array.isArray(earlier.claims)) throw new HandlerError("invalid_input", `${since}/${VERDICTS_FILE} is not a paper_evaluate verdicts file: run paper_evaluate again for that commit`);
  const fingerprints: Record<string, string> = {};
  for (const claim of earlier.claims as { id?: unknown; fingerprint?: unknown }[]) {
    if (typeof claim?.id === "string" && typeof claim.fingerprint === "string") fingerprints[claim.id] = claim.fingerprint;
  }
  return { out: since, commit: earlier.commit, fingerprints };
}

const statusOf = (verdict: Verdict, accepted: boolean): ClaimStatus => (verdict === "supported" ? (accepted ? "supported_accepted" : "supported_not_accepted") : verdict);

/** paper_scan's work, then the semantic layer, propagation and the norms over verdicts, and the report; writes nothing. */
export function evaluatePaper(input: PaperEvaluateInput): PaperReviewResult<PaperEvaluateSummary> {
  const read = readAtCommit(input);
  const structure = structureOf(read);
  const mechanical = mechanicalOf(input, read);
  const paths = dataPaths(read.paper, structure.registry);
  const texts = readFilesAt(input.dir, read.tree.commit, [...new Set(paths.values())]);
  for (const repoFile of paths.values()) {
    if (!texts.has(repoFile)) throw new HandlerError("not_found", `no data file ${repoFile} at ${read.tree.commit.slice(0, 8)}: the registry's evidence names it relative to ${read.paper}; commit it or fix the query`);
  }
  const dataFiles = new Map([...paths].map(([named, repoFile]) => [named, texts.get(repoFile)!]));
  const since = input.since === undefined ? null : sinceOf(input.dir, input.since);

  const evaluation = evaluateClaims(structure, dataFiles);
  const norms = checkNorms(structure, evaluation);
  const findings = layered(structure, mechanical, evaluation.findings, norms);
  const items = judgmentItems(structure.structural);

  const fingerprints = claimFingerprints(structure.document, structure.registry, evaluation.evidence);
  const entries = new Map(structure.registry.claims.map((claim) => [claim.id, claim]));
  const claims: ClaimReview[] = evaluation.propagation.map((verdict) => {
    const entry = entries.get(verdict.id);
    const operands = new Set(entry === undefined ? [] : predicateOperands(entry));
    const tagged = new Set(structure.document.sentences.filter((sentence) => sentence.claims.includes(verdict.id)).map((sentence) => sentence.line));
    return {
      id: verdict.id,
      status: statusOf(verdict.verdict, verdict.accepted),
      verdict: verdict.verdict,
      accepted: verdict.accepted,
      fingerprint: fingerprints[verdict.id] ?? null,
      chain: verdict.chain,
      unansweredDefeaters: verdict.unansweredDefeaters,
      numbers: evaluation.numbers.filter((match) => tagged.has(match.line) && match.operands.some((operand) => operands.has(operand))),
    };
  });
  const changes = since === null ? null : { out: since.out, commit: since.commit, ...claimChanges(since.fingerprints, fingerprints) };

  const summary: PaperEvaluateSummary = {
    ...summaryOf(input, read, structure, findings, norms, items.length),
    dataFiles: [...new Set(paths.values())].sort(compareText),
    verdicts: Object.fromEntries(CLAIM_STATUSES.map((status) => [status, claims.filter((claim) => claim.status === status).length])) as Record<ClaimStatus, number>,
    since: changes,
  };
  const graph = {
    ...structure.graph,
    nodes: structure.graph.nodes.map((node) => (node.kind === "claim" ? { ...node, fingerprint: fingerprints[node.id] ?? null } : node)),
    untested: structure.graph.untested.map((claim) => ({ ...claim, fingerprint: fingerprints[claim.id] ?? null })),
  };
  const report = renderReport({ summary, claims, findings, skipped: norms.skipped, overridden: overriddenOf(norms), judgment: items });
  const files = new Map([
    [ARGUMENT_GRAPH_FILE, serializeArgumentGraph(graph)],
    [FINDINGS_FILE, jsonl(findings)],
    [SUMMARY_FILE, json(summary)],
    [VERDICTS_FILE, json({ commit: read.tree.commit, paper: read.paper, claims, evidence: evaluation.evidence })],
    [REPORT_FILE, report],
  ]);
  return { summary, files };
}

/**
 * Writes a run's files into its out folder, resolved from `dir`. The files of the other tool's run
 * are removed first, so the folder holds only this run's; a folder that is the repo itself, resolves
 * outside it or lies in its git folder is refused before anything is touched.
 */
export function writePaperReview(dir: string, result: PaperReviewResult<PaperScanSummary>): string {
  const out = outFolderIn(dir, result.summary.out, DEFAULT_OUT);
  mkdirSync(out, { recursive: true });
  for (const file of [VERDICTS_FILE, REPORT_FILE]) if (!result.files.has(file)) rmSync(path.join(out, file), { force: true });
  for (const [file, text] of result.files) writeFileSync(path.join(out, file), text);
  return out;
}

