// paper_scan and paper_evaluate: the paper review's tools (docs/architecture/PAPER_REVIEW.md sections
// 1, 2 and 7). Each reads the paper, its claim registry and its data at one commit through git, never
// the working tree, runs the layers of src/engine/paper in the order section 2 sets, writes its files to
// its out folder and returns the summary. No model is called, and the same commit and inputs write the
// same bytes. Each claim gets a fingerprint, so a later run can list the claims that changed since.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ArgumentGraph,
  canonical,
  CLAIM_STATUSES,
  type ClaimChanges,
  type ClaimRegistry,
  type ClaimReview,
  type ClaimStatus,
  checkNorms,
  type DocumentGraph,
  type EvidenceValue,
  evaluateClaims,
  type Finding as StructuralFinding,
  type JudgmentItem,
  type Layer,
  type LayeredFinding,
  LAYERS,
  MECHANICAL_TYPES,
  type NormCheck,
  NORMS,
  type OverriddenFinding,
  type PaperEvaluateSummary,
  type PaperScanSummary,
  type RegistryClaim,
  type RegistryEntry,
  renderReport,
  reviewStructure,
  serializeArgumentGraph,
  type Verdict,
} from "../../paper/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type CommitTree, type Finding as MechanicalFinding, outFolderIn, readCommitTree, readFilesAt, type RulesRecord, scanRules, type ToolCatalog } from "../../rules/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { noBaseBranch } from "./feature-branches.ts";

/** Code-point order, so the same input sorts the same on every machine and locale. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const ARGUMENT_GRAPH_FILE = "argument-graph.json";
const FINDINGS_FILE = "findings.jsonl";
const SUMMARY_FILE = "summary.json";
const VERDICTS_FILE = "verdicts.json";
const REPORT_FILE = "report.md";
const DEFAULT_OUT = ".tmb/paper-review/<commit>/";

type PaperReviewInput = {
  dir: string;
  tree: CommitTree;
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
type PaperEvaluateInput = PaperReviewInput & { since?: string };

/** What one run writes, by file name in its out folder, and the summary it returns. */
type PaperReviewResult<Summary> = { summary: Summary; files: Map<string, string> };

/** The rules scan needs a tool catalog and a record; the paper review keeps none of their findings. */
const NO_TOOLS: ToolCatalog = { isToolName: () => false, prefixes: [], inputFields: new Set(), codeGraph: null };
const NO_RECORD: RulesRecord = { issueOf: () => null, refOf: () => null, closedAt: () => null, entries: () => [], schemaNames: new Set() };

const repoPath = (file: string) => path.posix.normalize(file.replace(/^\.\//, ""));
const jsonl = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

type Read = { tree: CommitTree; paper: string; registry: string; markdown: string; registryJson: { ok: true; value: unknown } | { ok: false; reason: string } };

function readAtCommit(input: PaperReviewInput): Read {
  const { tree } = input;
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
function scanPaper(input: PaperReviewInput): PaperReviewResult<PaperScanSummary> {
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
function evaluatePaper(input: PaperEvaluateInput): PaperReviewResult<PaperEvaluateSummary> {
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

/** Whether `out` holds an earlier paper review's run: its summary.json parses and carries the judgment item count every paper review summary has. */
function isPaperReviewOutFolder(out: string): boolean {
  const file = path.join(out, SUMMARY_FILE);
  if (!existsSync(file)) return false;
  try {
    const summary: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof summary === "object" && summary !== null && typeof (summary as { judgmentItems?: unknown }).judgmentItems === "number";
  } catch {
    return false;
  }
}

function safeOutputModes(out: string, files: Iterable<string>): Map<string, number> {
  const modes = new Map<string, number>();
  for (const file of files) {
    const target = path.join(out, file);
    const stats = lstatSync(target, { throwIfNoEntry: false });
    if (stats === undefined) continue;
    if (!stats.isFile() || stats.nlink !== 1) {
      throw new HandlerError("invalid_input", `unsafe paper review output ${target}: move it aside or choose another out folder`);
    }
    modes.set(file, stats.mode & 0o777);
  }
  return modes;
}

function writePaperReview(dir: string, result: PaperReviewResult<PaperScanSummary>): void {
  const out = outFolderIn(dir, result.summary.out, DEFAULT_OUT);
  const modes = safeOutputModes(out, result.files.keys());
  const stale = !result.files.has(REPORT_FILE) && isPaperReviewOutFolder(out) ? [VERDICTS_FILE, REPORT_FILE] : [];
  safeOutputModes(out, stale);

  mkdirSync(out, { recursive: true });
  const staged = mkdtempSync(path.join(out, ".paper-review-"));
  try {
    for (const [file, text] of result.files) {
      const target = path.join(staged, file);
      const mode = modes.get(file);
      writeFileSync(target, text, { flag: "wx", mode });
      if (mode !== undefined) chmodSync(target, mode);
    }
    for (const file of result.files.keys()) renameSync(path.join(staged, file), path.join(out, file));
    for (const file of stale) rmSync(path.join(out, file), { force: true });
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

// --- fingerprints ------------------------------------------------------------------------------

/** The ids a claim's predicate names as operands, as written; none when it has no readable list. */
function predicateOperands(claim: RegistryEntry): string[] {
  const predicate = claim.predicate;
  if (typeof predicate !== "object" || predicate === null || !Array.isArray((predicate as { operands?: unknown }).operands)) return [];
  return ((predicate as { operands: unknown[] }).operands).filter((operand): operand is string => typeof operand === "string");
}

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

/** Each registry claim's fingerprint, by id in id order. A sub-claim reached again on its own path stands as a cycle mark. */
function claimFingerprints(document: DocumentGraph, registry: ClaimRegistry, evidence: readonly EvidenceValue[]): Record<string, string> {
  const claims = new Map<string, RegistryClaim>(registry.claims.map((claim) => [claim.id, claim]));
  const values = new Map(evidence.map((value) => [value.id, value.resolved ? { value: value.value } : { unresolved: value.reason }]));
  const subClaims = new Map<string, string[]>();
  for (const claim of registry.claims) for (const parent of claim.parents) subClaims.set(parent, [...(subClaims.get(parent) ?? []), claim.id]);
  const acyclic = new Map<string, string>();

  const fingerprint = (id: string, path: ReadonlySet<string>): { hash: string; cyclic: boolean } => {
    const known = acyclic.get(id);
    if (known !== undefined) return { hash: known, cyclic: false };
    if (path.has(id)) return { hash: `cycle:${id}`, cyclic: true };
    const claim = claims.get(id)!;
    const within = new Set(path).add(id);
    const subs = [...(subClaims.get(id) ?? [])].sort(compareText).map((sub) => ({ id: sub, ...fingerprint(sub, within) }));
    const hash = sha256({
      entry: claim,
      sentences: document.sentences.filter((sentence) => sentence.claims.includes(id)).map((sentence) => sentence.text),
      operands: predicateOperands(claim).map((operand) => ({ id: operand, ...(values.get(operand) ?? { unresolved: "no such evidence" }) })),
      subClaims: subs.map((sub) => ({ id: sub.id, fingerprint: sub.hash })),
    });
    const cyclic = subs.some((sub) => sub.cyclic);
    if (!cyclic) acyclic.set(id, hash);
    return { hash, cyclic };
  };

  return Object.fromEntries([...claims.keys()].sort(compareText).map((id) => [id, fingerprint(id, new Set()).hash]));
}

/** The claims whose fingerprint differs between two runs, and those only one run has, each in id order. */
function claimChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): ClaimChanges {
  const ids = (record: Readonly<Record<string, string>>) => Object.keys(record).sort(compareText);
  return {
    changed: ids(after).filter((id) => id in before && before[id] !== after[id]),
    added: ids(after).filter((id) => !(id in before)),
    removed: ids(before).filter((id) => !(id in after)),
  };
}

// --- the tools ---------------------------------------------------------------------------------

const COMMON_PROPERTIES = {
  repo: {
    type: "string",
    description: "The repo of the paper by its workspace name (settings_get lists them); needed only in a workspace of several repos.",
    pattern: NOT_BLANK,
  },
  commit: { type: "string", description: "The commit, branch or tag to read; default the base branch's tip.", pattern: NOT_BLANK },
  paper: { type: "string", description: "Repo path of the paper's Markdown file, read at commit.", pattern: NOT_BLANK },
  registry: { type: "string", description: "Repo path of the claim registry, read at commit; default claims.json in the paper's folder.", pattern: NOT_BLANK },
  vocabulary: {
    type: "string",
    description: "Repo path of a keys file, as rules_scan's: a markdown table headed | key | aliases | retired |. With it, retired names in the paper are findings.",
    pattern: NOT_BLANK,
  },
  out: { type: "string", description: "Folder to write to, from the repo; default .tmb/paper-review/<commit's first 8>/.", pattern: NOT_BLANK },
} as const;

export const paperScanSchema: InputSchema = {
  type: "object",
  properties: { ...COMMON_PROPERTIES },
  required: ["paper"],
  additionalProperties: false,
};

export const paperEvaluateSchema: InputSchema = {
  type: "object",
  properties: {
    ...COMMON_PROPERTIES,
    since: { type: "string", description: "The out folder of an earlier paper_evaluate, from the repo: the summary and report list the claims changed, added or removed since.", pattern: NOT_BLANK },
  },
  required: ["paper"],
  additionalProperties: false,
};

type Named = { repo?: string; commit?: string; paper: string; registry?: string; vocabulary?: string; out?: string; since?: string };

function targetOf(store: Store, context: OperationContext, named: Named): { dir: string; tree: CommitTree } {
  const target = resolveRepo(store, context.projectDir, named.repo);
  if (named.commit !== undefined) return { dir: target.dir, tree: readCommitTree(target.dir, named.commit) };
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  return { dir: target.dir, tree: readCommitTree(target.dir, target.baseBranch, { preferOrigin: true }) };
}

export function paperScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperScanSummary {
  const named = validateInput<Named>("paper_scan", paperScanSchema, input);
  const { dir, tree } = targetOf(store, context, named);
  const result = scanPaper({ dir, tree, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out });
  writePaperReview(dir, result);
  return result.summary;
}

export function paperEvaluate(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperEvaluateSummary {
  const named = validateInput<Named>("paper_evaluate", paperEvaluateSchema, input);
  const { dir, tree } = targetOf(store, context, named);
  const result = evaluatePaper({ dir, tree, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out, since: named.since });
  writePaperReview(dir, result);
  return result.summary;
}
