// paper_scan, paper_evaluate and paper_compare: the paper review's tools (docs/architecture/PAPER_REVIEW.md
// sections 1, 2 and 7). Each reads the paper (Markdown, or LaTeX with its includes and .bib files when it
// ends in .tex), its claim registry and its data at one commit through git,
// never the working tree, runs the layers of src/engine/paper in the order section 2 sets, writes its files
// to its out folder and returns the summary. No model is called, and the same commit and inputs write the
// same bytes. Each claim gets a fingerprint, so a later run can list the claims that changed since, and
// paper_compare evaluates two commits the same way and writes what changed between them. paper_evaluate
// also writes the review snapshot, and both tools report a committed snapshot whose inputs moved on.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type ArgumentGraph,
  buildSnapshot,
  canonical,
  changedInputs,
  CLAIM_STATUSES,
  type ClaimChanges,
  type ClaimEvaluation,
  type ClaimRegistry,
  type ClaimReview,
  type ClaimStatus,
  checkNorms,
  comparePaperReviews,
  type ComparedSide,
  comparisonCounts,
  type DataFileRead,
  deadDataKeys,
  type DefeaterRaiser,
  defeaterRaiser,
  type DocumentGraph,
  type EvidenceValue,
  evaluateClaims,
  folderOf,
  joined,
  parseLatex,
  type ParseResult,
  type Finding as StructuralFinding,
  type JudgmentItem,
  type Layer,
  type LayeredFinding,
  LAYERS,
  MECHANICAL_TYPES,
  type NormCheck,
  type NormFacts,
  NORMS,
  type OverriddenFinding,
  type PaperCompareSummary,
  type PaperEvaluateSummary,
  type PaperScanSummary,
  paperReleases,
  pointedPaths,
  predicateOperands,
  readPlan,
  readSnapshot,
  type RegistryClaim,
  type RegistryCoverage,
  registryCoverage,
  renderComparison,
  renderReport,
  reviewSentences,
  reviewStructure,
  type SentenceReview,
  serializeArgumentGraph,
  serializeSnapshot,
  snapshotPathOf,
  type TermMatch,
  type Verdict,
  withSourceFiles,
} from "../../paper/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type CommitTree, type Finding as MechanicalFinding, outFolderIn, readCommitTree, readFilesAt, repoFileIn, type RulesRecord, scanRules, type ToolCatalog } from "../../rules/index.ts";
import { resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { knownBase, noBaseBranch } from "./feature-branches.ts";

/** Code-point order, so the same input sorts the same on every machine and locale. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const ARGUMENT_GRAPH_FILE = "argument-graph.json";
const FINDINGS_FILE = "findings.jsonl";
const SUMMARY_FILE = "summary.json";
const VERDICTS_FILE = "verdicts.json";
const REPORT_FILE = "report.md";
const SNAPSHOT_FILE = "snapshot.json";
const DEFAULT_OUT = ".tmb/paper-review/<commit>/<paper's repo path>/<scan or evaluate>/";

type PaperReviewTool = "scan" | "evaluate" | "compare";

/** DEFAULT_OUT for one run: unique to its full commit, its paper and its tool. */
function defaultOutOf(commit: string, paper: string, tool: PaperReviewTool): string {
  return path.posix.join(".tmb", "paper-review", commit, paper, tool);
}

type PaperReviewInput = {
  dir: string;
  /** The commit, branch or tag to read. */
  commit: string;
  /** The paper's Markdown or LaTeX (.tex) file, its repo path. */
  paper: string;
  /** The registry's repo path; left out, claims.json in the paper's folder. */
  registry?: string;
  /** The repo path of a rules-scan vocabulary, for retired names. */
  vocabulary?: string;
  /** The folder to write to, from `dir`; left out, DEFAULT_OUT. */
  out?: string;
};

/** paper_evaluate's input: an earlier run's out folder in `since` lists the claims that changed since. */
type PaperEvaluateInput = PaperReviewInput & { since?: string };

/** What one run writes, by file name in its out folder, and the summary it returns. */
type PaperReviewResult<Summary> = { summary: Summary; files: Map<string, string> };

/** The rules scan needs a tool catalog and a record; the paper review keeps none of their findings. */
const NO_TOOLS: ToolCatalog = { isToolName: () => false, prefixes: [], inputFields: new Set() };
const NO_RECORD: RulesRecord = { issueOf: () => null, refOf: () => null, closedAt: () => null, entries: () => [], schemaNames: new Set() };

const repoPath = (file: string) => path.posix.normalize(file.replace(/^\.\//, ""));
const jsonl = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** `source` is the Markdown text, or the LaTeX paper already parsed; `files` the repo paths of the paper's own files read, the paper first. */
type Read = { tree: CommitTree; paper: string; registry: string; source: string | ParseResult; files: string[]; registryJson: { ok: true; value: unknown } | { ok: false; reason: string } };

const isLatex = (paper: string) => path.posix.extname(paper).toLowerCase() === ".tex";

function readAtCommit(input: PaperReviewInput): Read {
  const tree = readCommitTree(input.dir, input.commit);
  const paper = repoPath(input.paper);
  const registry = repoPath(input.registry ?? path.posix.join(path.posix.dirname(paper), "claims.json"));
  const texts = readFilesAt(input.dir, tree.commit, [paper, registry]);
  const at = tree.commit.slice(0, 8);
  const text = texts.get(paper);
  if (text === undefined) throw new HandlerError("not_found", `no paper ${paper} at ${at}: give the repo path of a committed Markdown or LaTeX (.tex) file`);
  const registryText = texts.get(registry);
  if (registryText === undefined) throw new HandlerError("not_found", `no registry ${registry} at ${at}: commit the claim registry, or name it with registry`);
  let source: string | ParseResult = text;
  let files = [paper];
  if (isLatex(paper)) {
    const parsed = parseLatex(paper, (file) => (file === paper ? text : readFilesAt(input.dir, tree.commit, [file]).get(file)));
    source = parsed;
    if (parsed.ok) files = parsed.document.latex?.read ?? files;
  }
  try {
    return { tree, paper, registry, source, files, registryJson: { ok: true, value: JSON.parse(registryText) } };
  } catch (error) {
    return { tree, paper, registry, source, files, registryJson: { ok: false, reason: (error as Error).message } };
  }
}

type Structure = { document: DocumentGraph; registry: ClaimRegistry; graph: ArgumentGraph; structural: StructuralFinding[] };

function structureOf(read: Read): Structure {
  const review = reviewStructure(read.source, read.registryJson.ok ? read.registryJson.value : {});
  if (!review.ok) throw new HandlerError("refused", `the paper ${read.paper} does not parse at line ${review.error.line}: ${review.error.reason}`);
  const unparsed: StructuralFinding[] = read.registryJson.ok ? [] : [{ type: "invalid_registry", subject: "registry", detail: `the registry ${read.registry} is not valid JSON: ${read.registryJson.reason}`, sites: [] }];
  return { document: review.document, registry: review.registry, graph: review.graph, structural: [...unparsed, ...review.findings] };
}

function mechanicalOf(input: PaperReviewInput, read: Read): MechanicalFinding[] {
  const pages = read.files.filter((file) => file === read.paper || isLatex(file));
  const scan = scanRules({ dir: input.dir, commit: read.tree.commit, paths: pages, vocabulary: input.vocabulary, tools: NO_TOOLS, record: NO_RECORD });
  return scan.mechanical.filter((finding) => (MECHANICAL_TYPES as readonly string[]).includes(finding.type));
}

/** A path as written, without a key after a colon or a hash and without a leading ./, so a pointer and a missing path compare. */
const pathPart = (written: string) => written.split(/[:#]/)[0]!.replace(/^\.\//, "");

/**
 * The rules scan's findings with each missing_path site left out where a dead_data_key names the same path on the
 * same file and line: one fault, one finding. A missing_path left with no site is dropped.
 */
function withoutDeadDataKeys(mechanical: readonly MechanicalFinding[], structural: readonly LayeredFinding[], paper: string): MechanicalFinding[] {
  const siteKey = (file: string, line: number, written: string) => JSON.stringify([file, line, pathPart(written)]);
  const dead = new Set(structural.filter((finding) => finding.type === "dead_data_key").flatMap((finding) => finding.lines.map((line, index) => siteKey(finding.files?.[index] ?? paper, line, finding.subject))));
  return mechanical.flatMap((finding) => {
    if (finding.type !== "missing_path") return [finding];
    const sites = finding.sites.filter((site) => !dead.has(siteKey(site.page, site.line, finding.subject)));
    return sites.length === 0 ? [] : [{ ...finding, sites }];
  });
}

/** The findings by layer, each line of the paper's document graph written as its file's line; the rules scan's sites already name their file. */
function layered(read: Read, structure: Structure, structural: readonly StructuralFinding[], mechanical: readonly MechanicalFinding[], semantic: readonly StructuralFinding[], norms: NormCheck): LayeredFinding[] {
  const of = (layer: Layer) => (finding: StructuralFinding) => ({ layer, type: finding.type, subject: finding.subject, detail: finding.detail, lines: finding.sites });
  const located = (findings: LayeredFinding[]) => withSourceFiles(findings, structure.document, read.paper);
  const mechanicalOne = (finding: MechanicalFinding): LayeredFinding => {
    const files = finding.sites.map((site) => site.page);
    return { layer: "structural", type: finding.type, subject: finding.subject, detail: finding.detail, lines: finding.sites.map((site) => site.line), ...(files.some((file) => file !== read.paper) ? { files } : {}) };
  };
  const structuralFindings = located(structural.map(of("structural")));
  return [
    ...structuralFindings,
    ...withoutDeadDataKeys(mechanical, structuralFindings, read.paper).map(mechanicalOne),
    ...located(semantic.map(of("semantic"))),
    ...located(norms.findings.map((finding) => ({ layer: "norm" as const, type: finding.norm, subject: finding.subject, detail: finding.detail, lines: finding.sites }))),
  ];
}

/** The untagged sentences holding a claim marker, and the tagged sentences a person must confirm. */
function judgmentItems(structural: readonly StructuralFinding[], sentences: SentenceReview): JudgmentItem[] {
  const untagged = structural
    .filter((finding) => finding.type === "untagged_claim_sentence")
    .flatMap((finding) => finding.sites.map((line): JudgmentItem => ({ kind: "untagged_claim_sentence", line, text: finding.subject, detail: finding.detail })));
  const unverified = sentences.sentences
    .filter((sentence) => sentence.status === "unverified")
    .map((sentence): JudgmentItem => ({ kind: "unverified_sentence", line: sentence.line, text: sentence.text, detail: `a person must confirm it states the claim ${sentence.claim}, in that claim's confirmed list` }));
  return [...untagged, ...unverified].sort((a, b) => a.line - b.line || compareText(a.text, b.text) || compareText(a.detail, b.detail));
}

function overriddenOf(norms: NormCheck): OverriddenFinding[] {
  return norms.overridden.map((finding) => ({ norm: finding.norm, source: finding.source, subject: finding.subject, detail: finding.detail, lines: finding.sites, overriddenBy: finding.overriddenBy }));
}

function summaryOf(tool: PaperReviewTool, input: PaperReviewInput, read: Read, structure: Structure, findings: readonly LayeredFinding[], norms: NormCheck, items: number, coverage: RegistryCoverage): PaperScanSummary {
  const types: Record<string, number> = {};
  for (const finding of findings) types[`${finding.layer}.${finding.type}`] = (types[`${finding.layer}.${finding.type}`] ?? 0) + 1;
  return {
    commit: read.tree.commit,
    committedAt: read.tree.committedAt,
    paper: read.paper,
    registry: read.registry,
    registryVersion: structure.registry.version,
    vocabulary: input.vocabulary === undefined ? null : repoPath(input.vocabulary),
    out: input.out ?? defaultOutOf(read.tree.commit, read.paper, tool),
    claims: { registered: structure.registry.claims.length, inGraph: structure.graph.nodes.filter((node) => node.kind === "claim").length, leftOut: structure.graph.untested.map((claim) => claim.id) },
    findings: Object.fromEntries(LAYERS.map((layer) => [layer, findings.filter((finding) => finding.layer === layer).length])) as Record<Layer, number>,
    types: Object.fromEntries(Object.entries(types).sort(([a], [b]) => compareText(a, b))),
    norms: { findings: norms.findings.length, skipped: norms.skipped.map((norm) => norm.norm), overridden: norms.overridden.length },
    judgmentItems: items,
    defeaters: { raisedByAuthor: coverage.defeatersRaisedByAuthor.count, raisedByAgent: coverage.defeatersRaisedByAgent.count },
    coverage,
  };
}

/** The structural layer, the structural norms and the rules scan's checks on the paper; writes nothing. */
function scanPaper(input: PaperReviewInput): PaperReviewResult<PaperScanSummary> {
  const read = readAtCommit(input);
  const structure = structureOf(read);
  const mechanical = mechanicalOf(input, read);
  const structural = new Set(NORMS.filter((norm) => norm.over === "structure").map((norm) => norm.id));
  const facts = normFactsAt(input.dir, read, structure.registry);
  const all = checkNorms(structure, { propagation: [] }, facts.facts);
  const norms: NormCheck = {
    findings: all.findings.filter((finding) => structural.has(finding.norm)),
    skipped: all.skipped.filter((norm) => structural.has(norm.norm)),
    overridden: all.overridden.filter((finding) => structural.has(finding.norm)),
  };
  const inputs = blobHashesAt(input.dir, read.tree.commit, [...read.files, read.registry, ...dataPaths(read.paper, structure.registry).values(), ...facts.inputs]);
  const stale = staleSnapshotFindings(input.dir, read, inputs, null);
  const located = <T>(value: T) => withSourceFiles(value, structure.document, read.paper);
  const findings = layered(read, structure, [...structure.structural, ...deadDataKeysAt(input.dir, read, structure), ...facts.defects, ...stale], mechanical, [], norms);
  const items = judgmentItems(structure.structural, reviewSentences(structure.registry, structure.document));
  const summary = summaryOf("scan", input, read, structure, findings, norms, items.length, registryCoverage(structure.registry, structure.document));
  const files = new Map([
    [ARGUMENT_GRAPH_FILE, serializeArgumentGraph(located(structure.graph))],
    [FINDINGS_FILE, jsonl(findings)],
    [SUMMARY_FILE, json(summary)],
  ]);
  return { summary, files };
}

/**
 * The repo path of each data file the registry's evidence queries and norms.factors name, read relative to the paper, by the name the
 * registry gives; a name whose path leaves the repo is left out, so it reads as a missing file.
 */
function dataPaths(paper: string, registry: ClaimRegistry): Map<string, string> {
  const named = new Map<string, string>();
  const add = (file: string) => {
    const repoFile = joined(folderOf(paper), file);
    if (repoFile !== null) named.set(file, repoFile);
  };
  const factors = registry.norms.factors;
  if (factors !== null) add(factors.file);
  for (const entry of registry.evidence) {
    const query = entry.query;
    if (typeof query !== "object" || query === null) continue;
    const file = (query as { file?: unknown }).file;
    if (typeof file === "string" && file !== "") add(file);
  }
  return new Map([...named].sort(([a], [b]) => compareText(a, b)));
}

/** The largest file the data pointer check reads; a larger one is reported unread rather than read in part. */
const MAX_POINTED_FILE_BYTES = 16 * 1024 * 1024;

/** Each of `paths` at `commit`: its text, missing when it is no file there, or unread when it is too large or binary. */
function dataFilesAt(dir: string, commit: string, paths: readonly string[]): Map<string, DataFileRead> {
  const wanted = paths.filter((file) => !file.includes("\n"));
  const reads = new Map<string, DataFileRead>(paths.map((file) => [file, { status: "missing" }]));
  if (wanted.length === 0) return reads;
  const lines = gitLines(dir, ["cat-file", "--batch-check"], wanted.map((file) => `${commit}:${file}\n`).join(""), `git could not read the data files at ${commit} in ${dir}`);
  const small: string[] = [];
  wanted.forEach((file, index) => {
    const [, type, size] = (lines[index] ?? "").split(" ");
    if (type !== "blob") return;
    if (Number(size) > MAX_POINTED_FILE_BYTES) reads.set(file, { status: "unread", reason: `it is ${size} bytes, over the ${MAX_POINTED_FILE_BYTES} a data pointer check reads` });
    else small.push(file);
  });
  for (const [file, text] of readFilesAt(dir, commit, small)) reads.set(file, text.includes("\0") ? { status: "unread", reason: "it is binary" } : { status: "read", text });
  return reads;
}

/** The dead_data_key findings of the registry's evidence queries and the paper's code paths, the files read at the commit. */
function deadDataKeysAt(dir: string, read: Read, structure: Structure): StructuralFinding[] {
  const files = dataFilesAt(dir, read.tree.commit, pointedPaths(read.paper, structure.registry, structure.document));
  return deadDataKeys(read.paper, structure.registry, structure.document, files);
}

/** The repo path of norms.analyses' plan file, read relative to the paper; undefined when the registry names none, null when it leaves the repo. */
function planPathOf(paper: string, registry: ClaimRegistry): string | null | undefined {
  const analyses = registry.norms.analyses;
  return analyses === null ? undefined : joined(folderOf(paper), analyses.file);
}

type FactsAt = { facts: NormFacts; inputs: string[]; defects: StructuralFinding[] };

/**
 * What the norms of sections 10.5 and 10.10 need from git at the commit: the plan file's text, whether
 * each artifact path is a file or folder there, and the paper's files at the commit and at each release
 * tag its own artifact names. A release tag git does not know is a registry defect.
 */
function normFactsAt(dir: string, read: Read, registry: ClaimRegistry): FactsAt {
  const facts: NormFacts = {};
  const inputs: string[] = [];
  const defects: StructuralFinding[] = [];
  const plan = planPathOf(read.paper, registry);
  if (plan === null) facts.plan = null;
  else if (plan !== undefined) {
    facts.plan = readFilesAt(dir, read.tree.commit, [plan]).get(plan) ?? null;
    inputs.push(plan);
  }
  const artifacts = registry.norms.artifacts;
  if (artifacts !== null) {
    const exists = (repoPath: string) => read.tree.files.some((file) => file === repoPath || file.startsWith(`${repoPath}/`));
    facts.paths = new Map(artifacts.flatMap((artifact) => (artifact.path === null ? [] : [[artifact.path, exists(artifact.path)] as const])));
    const files = read.files;
    facts.releases = paperReleases(artifacts, read.paper).map(({ artifact, tag }) => {
      const atCommit = blobHashesAt(dir, read.tree.commit, files);
      let tagged: string | null = null;
      try {
        tagged = readCommitTree(dir, `refs/tags/${tag}`).commit;
      } catch (error) {
        if (!(error instanceof HandlerError)) throw error;
      }
      if (tagged === null) {
        defects.push({ type: "invalid_registry", subject: `norms.artifacts.${artifact}.release`, detail: `the artifact ${artifact} names the release tag ${tag}, which is no tag of the repo at ${dir}: create the tag or fix the name`, sites: [] });
      }
      return { artifact, tag, atCommit, atTag: tagged === null ? null : blobHashesAt(dir, tagged, files) };
    });
  }
  return { facts, inputs, defects };
}

function sinceOf(dir: string, since: string, paper: string): { out: string; commit: string; fingerprints: Record<string, string> } {
  const file = path.join(outFolderIn(dir, since, DEFAULT_OUT), VERDICTS_FILE);
  if (!existsSync(file)) throw new HandlerError("not_found", `no ${VERDICTS_FILE} in ${since}: give the out folder of an earlier paper_evaluate`);
  let earlier: { commit?: unknown; paper?: unknown; claims?: unknown };
  try {
    earlier = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new HandlerError("invalid_input", `${since}/${VERDICTS_FILE} is not JSON: run paper_evaluate again for that commit`);
  }
  if (typeof earlier.commit !== "string" || typeof earlier.paper !== "string" || !Array.isArray(earlier.claims)) {
    throw new HandlerError("invalid_input", `${since}/${VERDICTS_FILE} is not a paper_evaluate verdicts file: run paper_evaluate again for that commit`);
  }
  if (earlier.paper !== paper) throw new HandlerError("invalid_input", `since ${since} is a run of the paper ${earlier.paper}, not of ${paper}: give an earlier paper_evaluate of ${paper}`);
  const fingerprints: Record<string, string> = {};
  for (const claim of earlier.claims as { id?: unknown; fingerprint?: unknown }[]) {
    if (typeof claim?.id === "string" && typeof claim.fingerprint === "string") fingerprints[claim.id] = claim.fingerprint;
  }
  return { out: since, commit: earlier.commit, fingerprints };
}

const statusOf = (verdict: Verdict, accepted: boolean): ClaimStatus => (verdict === "supported" ? (accepted ? "supported_accepted" : "supported_not_accepted") : verdict);

type Evaluation = {
  read: Read;
  structure: Structure;
  paths: Map<string, string>;
  evaluation: ClaimEvaluation;
  norms: NormCheck;
  findings: LayeredFinding[];
  items: JudgmentItem[];
  fingerprints: Record<string, string>;
  claims: ClaimReview[];
  /** snapshot.json's text. */
  snapshot: string;
};

/** paper_scan's work, then the semantic layer, propagation and the norms over verdicts; reads git only. */
function evaluateAt(input: PaperReviewInput): Evaluation {
  const read = readAtCommit(input);
  const structure = structureOf(read);
  const mechanical = mechanicalOf(input, read);
  const paths = dataPaths(read.paper, structure.registry);
  const texts = readFilesAt(input.dir, read.tree.commit, [...new Set(paths.values())]);
  const dataFiles = new Map([...paths].flatMap(([named, repoFile]) => (texts.has(repoFile) ? [[named, texts.get(repoFile)!] as const] : [])));

  const evaluation = evaluateClaims(structure, dataFiles);
  const facts = normFactsAt(input.dir, read, structure.registry);
  const norms = checkNorms(structure, evaluation, facts.facts);
  const items = judgmentItems(structure.structural, evaluation.sentences);

  const fingerprints = claimFingerprints(structure.document, structure.registry, evaluation.evidence, evaluation.terms, facts.facts.plan);
  const entries = new Map(structure.registry.claims.map((claim) => [claim.id, claim]));
  const raisers = new Map(structure.registry.defeaters.map((defeater) => [defeater.id, defeaterRaiser(defeater)]));
  const raised = <Defeater extends { id: string }>(defeater: Defeater): Defeater & { raisedBy: DefeaterRaiser | null } => ({ ...defeater, raisedBy: raisers.get(defeater.id) ?? null });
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
      unansweredDefeaters: verdict.unansweredDefeaters.map(raised),
      answeredDefeaters: verdict.answeredDefeaters.map(raised),
      sentences: evaluation.sentences.sentences.filter((sentence) => sentence.claim === verdict.id).map(({ line, text, status, reason }) => ({ line, text, status, reason })),
      sentencesNotVerified: verdict.sentencesNotVerified,
      wrongNumbers: verdict.wrongNumbers,
      staleConfirmations: evaluation.sentences.stale.filter((confirmation) => confirmation.claim === verdict.id).map(({ sentence, by, on }) => ({ sentence, by, on })),
      numbers: evaluation.numbers.filter((match) => tagged.has(match.line) && match.operands.some((operand) => operands.has(operand))),
    };
  });
  const inputs = blobHashesAt(input.dir, read.tree.commit, [...read.files, read.registry, ...paths.values(), ...facts.inputs]);
  const snapshot = serializeSnapshot(buildSnapshot({ paper: read.paper, registry: read.registry, inputs, graph: structure.graph, verdicts: evaluation.verdicts, claims }));
  const stale = staleSnapshotFindings(input.dir, read, inputs, snapshot);
  const findings = layered(read, structure, [...structure.structural, ...deadDataKeysAt(input.dir, read, structure), ...facts.defects, ...stale], mechanical, evaluation.findings, norms);
  const located = <T>(value: T) => withSourceFiles(value, structure.document, read.paper);
  return { read, structure, paths, evaluation, norms, findings, items: located(items), fingerprints, claims: located(claims), snapshot };
}

/** evaluateAt's result as paper_evaluate writes it: its files, the report and the summary; writes nothing. */
function evaluatePaper(input: PaperEvaluateInput): PaperReviewResult<PaperEvaluateSummary> {
  const { read, structure, paths, evaluation, norms, findings, items, fingerprints, claims, snapshot } = evaluateAt(input);
  const since = input.since === undefined ? null : sinceOf(input.dir, input.since, read.paper);
  const changes = since === null ? null : { out: since.out, commit: since.commit, ...claimChanges(since.fingerprints, fingerprints) };

  const summary: PaperEvaluateSummary = {
    ...summaryOf("evaluate", input, read, structure, findings, norms, items.length, registryCoverage(structure.registry, structure.document, evaluation.numbers)),
    dataFiles: [...new Set(paths.values())].filter((file) => read.tree.files.includes(file)).sort(compareText),
    verdicts: Object.fromEntries(CLAIM_STATUSES.map((status) => [status, claims.filter((claim) => claim.status === status).length])) as Record<ClaimStatus, number>,
    since: changes,
  };
  const graph = {
    ...structure.graph,
    nodes: structure.graph.nodes.map((node) => (node.kind === "claim" ? { ...node, fingerprint: fingerprints[node.id] ?? null } : node)),
    untested: structure.graph.untested.map((claim) => ({ ...claim, fingerprint: fingerprints[claim.id] ?? null })),
  };
  const report = renderReport({ summary, claims, findings, skipped: norms.skipped, overridden: withSourceFiles(overriddenOf(norms), structure.document, read.paper), judgment: items });
  const files = new Map([
    [ARGUMENT_GRAPH_FILE, serializeArgumentGraph(withSourceFiles(graph, structure.document, read.paper))],
    [FINDINGS_FILE, jsonl(findings)],
    [SUMMARY_FILE, json(summary)],
    [VERDICTS_FILE, json({ commit: read.tree.commit, paper: read.paper, registryVersion: structure.registry.version, claims, evidence: evaluation.evidence })],
    [REPORT_FILE, report],
    [SNAPSHOT_FILE, snapshot],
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

/**
 * Writes a run's files into its out folder, resolved from `dir`. When the folder holds an earlier
 * paper review's run, the files of the other tool's run are removed first, so the folder holds only
 * this run's; any other folder keeps its files. A folder that is the repo itself, resolves outside it
 * or lies in its git folder is refused before anything is touched.
 */
function writePaperReview(dir: string, result: PaperReviewResult<PaperScanSummary>): string {
  const out = outFolderIn(dir, result.summary.out, DEFAULT_OUT);
  mkdirSync(out, { recursive: true });
  if (isPaperReviewOutFolder(out)) for (const file of [VERDICTS_FILE, REPORT_FILE, SNAPSHOT_FILE]) if (!result.files.has(file)) rmSync(path.join(out, file), { force: true });
  for (const [file, text] of result.files) writeFileSync(path.join(out, file), text);
  return out;
}

// --- the snapshot ------------------------------------------------------------------------------

const GIT_TIMEOUT_MS = 60_000;

function gitLines(dir: string, args: readonly string[], input: string | undefined, failure: string): string[] {
  const result = spawnSync("git", args, { cwd: dir, input, timeout: GIT_TIMEOUT_MS });
  if (result.error || result.status !== 0) throw new HandlerError("refused", failure);
  return result.stdout.toString("utf8").split("\n");
}

/** The git blob hash of each of `paths` at `commit`, by path; a path that is not a file there is left out. */
function blobHashesAt(dir: string, commit: string, paths: readonly string[]): Record<string, string> {
  const wanted = [...new Set(paths)].filter((file) => !file.includes("\n"));
  if (wanted.length === 0) return {};
  const lines = gitLines(dir, ["cat-file", "--batch-check"], wanted.map((file) => `${commit}:${file}\n`).join(""), `git could not read the blob hashes at ${commit} in ${dir}`);
  const hashes: Record<string, string> = {};
  wanted.forEach((file, index) => {
    const [hash, type] = (lines[index] ?? "").split(" ");
    if (type === "blob" && hash !== undefined) hashes[file] = hash;
  });
  return hashes;
}

/** The git blob hash of each of `paths` as the working tree holds it, by path; a path that is not a file there is left out. */
function workingTreeHashes(dir: string, paths: readonly string[]): Record<string, string> {
  const present = paths.filter((file) => statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile() === true);
  if (present.length === 0) return {};
  const lines = gitLines(dir, ["hash-object", "--", ...present], undefined, `git could not hash the working tree's files in ${dir}`);
  return Object.fromEntries(present.map((file, index) => [file, lines[index] ?? ""]));
}

/**
 * One stale_snapshot finding when the commit holds the paper's snapshot and it is unreadable, of an unknown
 * version, or recorded other inputs than `inputs`; with `built`, the snapshot this run writes, also when the
 * inputs match but the claims or the graph differ. None when the commit holds no snapshot.
 */
function staleSnapshotFindings(dir: string, read: Read, inputs: Readonly<Record<string, string>>, built: string | null): StructuralFinding[] {
  const file = snapshotPathOf(read.paper);
  if (!read.tree.files.includes(file)) return [];
  const stale = (detail: string): StructuralFinding[] => [{ type: "stale_snapshot", subject: file, detail: `${detail}; run \`tmb paper snapshot ${read.paper}\` and commit the file`, sites: [] }];
  const text = readFilesAt(dir, read.tree.commit, [file]).get(file);
  if (text === undefined) return stale(`the snapshot ${file} is not a file at ${read.tree.commit.slice(0, 8)}`);
  const parsed = readSnapshot(text);
  if (!parsed.ok) return stale(`the snapshot ${file} is unreadable: ${parsed.reason}`);
  const changed = changedInputs(parsed.snapshot.inputs, inputs);
  if (changed.length > 0) return stale(`the snapshot ${file} is stale: ${changed.join(", ")} changed since it was taken`);
  if (built !== null && serializeSnapshot(parsed.snapshot) !== built) return stale(`the snapshot ${file} has the commit's inputs but other claims or another argument graph, as after a change in tmb's engine`);
  return [];
}

/**
 * Copies an evaluation's snapshot.json into the working tree beside the paper, as `<paper without
 * extension>.review.json`, and returns that repo path; it never commits. Refused, writing nothing, when
 * the working tree's paper, a file it includes, the registry or a data file differs from the evaluated commit's, since the
 * snapshot would be stale once committed.
 */
export function placePaperSnapshot(dir: string, summary: PaperEvaluateSummary): string {
  const text = readFileSync(path.join(outFolderIn(dir, summary.out, DEFAULT_OUT), SNAPSHOT_FILE), "utf8");
  const parsed = readSnapshot(text);
  if (!parsed.ok) throw new HandlerError("refused", `the evaluation's ${SNAPSHOT_FILE} in ${summary.out} is unreadable: ${parsed.reason}`);
  const files = Object.keys(parsed.snapshot.inputs);
  const changed = changedInputs(parsed.snapshot.inputs, workingTreeHashes(dir, files));
  if (changed.length > 0) {
    throw new HandlerError(
      "refused",
      `the working tree's ${changed.join(", ")} differ from ${summary.commit.slice(0, 8)}, so the snapshot would be stale once committed: commit them and snapshot that commit, or restore them`,
    );
  }
  const target = snapshotPathOf(summary.paper);
  const file = repoFileIn(dir, target);
  if (existsSync(file)) {
    if (!statSync(file).isFile()) throw new HandlerError("refused", `${target} is not a file: move it away, then run again`);
    const present = readSnapshot(readFileSync(file, "utf8"));
    if (!present.ok) {
      throw new HandlerError("refused", `${target} is there and is not a review snapshot, as ${present.reason}, so it is not overwritten: move it away, then run again`);
    }
  }
  writeFileSync(file, text);
  return target;
}

// --- fingerprints ------------------------------------------------------------------------------

const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

/**
 * Each registry claim's fingerprint, by id in id order: its entry, its tagged sentences, the registry
 * entries of its defeaters and of its operands' evidence with the parts they derive from, its operands'
 * values, the defined terms that evidence is held to, its sub-claims' fingerprints and those of the registered claims its
 * defeaters and its controlledBy name in answeredBy. Its entry holds its varies and controlledBy. A claim naming an
 * analysis also holds the plan file's name and what the plan's text says of that analysis. Claims resting on each
 * other in a cycle are hashed once as a group: each stands as a cycle mark in the others, and each fingerprint
 * covers the whole group's, so a change beneath any of them changes all of them.
 */
function claimFingerprints(document: DocumentGraph, registry: ClaimRegistry, evidence: readonly EvidenceValue[], terms: readonly TermMatch[], planText?: string | null): Record<string, string> {
  const planFile = registry.norms.analyses?.file ?? null;
  const plan = planFile === null || planText === undefined ? null : planText === null ? { missing: true as const } : readPlan(planText, planFile);
  const analysisOf = (id: string) => ({
    file: planFile,
    plan: plan === null || "missing" in plan ? plan : plan.ok ? (plan.analyses.find((analysis) => analysis.id === id) ?? { id, missing: true }) : { unreadable: plan.reason },
  });
  const termEntries = new Map((registry.terms ?? []).map((term) => [term.id, term]));
  const claims = new Map<string, RegistryClaim>(registry.claims.map((claim) => [claim.id, claim]));
  const defeaters = new Map(registry.defeaters.map((entry) => [entry.id, entry]));
  const evidenceEntries = new Map(registry.evidence.map((entry) => [entry.id, entry]));
  const values = new Map(evidence.map((value) => [value.id, value.resolved ? { value: value.value } : { unresolved: value.reason }]));
  const subClaims = new Map<string, string[]>();
  for (const claim of registry.claims) for (const parent of claim.parents) subClaims.set(parent, [...(subClaims.get(parent) ?? []), claim.id]);
  const withParts = (operands: readonly string[]): string[] => {
    const reached: string[] = [];
    const pending = [...operands].reverse();
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (reached.includes(next)) continue;
      reached.push(next);
      const derive = evidenceEntries.get(next)?.derive as { of?: unknown } | undefined;
      if (Array.isArray(derive?.of)) pending.push(...derive.of.filter((part): part is string => typeof part === "string").reverse());
    }
    return reached;
  };

  const answeringClaims = (claim: RegistryClaim): string[] => {
    const named = [...[claim.defeaters ?? []].flat().map((defeater) => defeaters.get(defeater)?.answeredBy), ...(claim.controlledBy ?? []).map((control) => control.answeredBy)];
    return [...new Set(named.filter((answer): answer is string => typeof answer === "string" && claims.has(answer)))].sort(compareText);
  };
  const subsOf = (id: string) => [...(subClaims.get(id) ?? [])].sort(compareText);
  const restsOn = new Map([...claims].map(([id, claim]) => [id, [...subsOf(id), ...answeringClaims(claim)]]));

  const fingerprints = new Map<string, string>();
  /** The claim's hash, each claim it rests on standing as its fingerprint, or as a cycle mark while its group has none. */
  const hashOf = (id: string): string => {
    const claim = claims.get(id)!;
    const held = (other: string) => ({ id: other, fingerprint: fingerprints.get(other) ?? `cycle:${other}` });
    const reached = withParts(predicateOperands(claim));
    return sha256({
      entry: claim,
      sentences: document.sentences.filter((sentence) => sentence.claims.includes(id)).map((sentence) => sentence.text),
      defeaters: [claim.defeaters ?? []].flat().map((defeater) => defeaters.get(defeater) ?? { id: defeater, missing: true }),
      evidence: reached.map((operand) => evidenceEntries.get(operand) ?? { id: operand, missing: true }),
      terms: terms.filter((match) => reached.includes(match.evidence)).map((match) => ({ ...match, entry: termEntries.get(match.term) ?? null })),
      operands: predicateOperands(claim).map((operand) => ({ id: operand, ...(values.get(operand) ?? { unresolved: "no such evidence" }) })),
      subClaims: subsOf(id).map(held),
      answeringClaims: answeringClaims(claim).map(held),
      ...(typeof claim.analysis === "string" ? { analysis: analysisOf(claim.analysis) } : {}),
    });
  };

  for (const group of stronglyConnected([...claims.keys()].sort(compareText), restsOn)) {
    const hashes = group.sort(compareText).map((id) => ({ id, hash: hashOf(id) }));
    const cycle = group.length > 1 || restsOn.get(group[0]!)!.includes(group[0]!);
    const whole = cycle ? sha256(hashes) : null;
    for (const { id, hash } of hashes) fingerprints.set(id, whole === null ? hash : sha256({ claim: hash, cycle: whole }));
  }
  return Object.fromEntries([...claims.keys()].sort(compareText).map((id) => [id, fingerprints.get(id)!]));
}

/** The strongly connected components of the graph (Tarjan), each after every component it has an edge to. */
function stronglyConnected(nodes: readonly string[], edges: ReadonlyMap<string, readonly string[]>): string[][] {
  const index = new Map<string, number>();
  const open: string[] = [];
  const isOpen = new Set<string>();
  const components: string[][] = [];
  /** Visits `node` and returns the lowest index of an open node it reaches. */
  const visit = (node: string): number => {
    const own = index.size;
    index.set(node, own);
    open.push(node);
    isOpen.add(node);
    let low = own;
    for (const next of edges.get(node) ?? []) {
      const seen = index.get(next);
      if (seen === undefined) low = Math.min(low, visit(next));
      else if (isOpen.has(next)) low = Math.min(low, seen);
    }
    if (low === own) {
      const component = open.splice(open.lastIndexOf(node));
      for (const member of component) isOpen.delete(member);
      components.push(component);
    }
    return low;
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return components;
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

// --- the comparison ----------------------------------------------------------------------------

const COMPARISON_FILE = "comparison.json";
const COMPARISON_REPORT_FILE = "comparison.md";
const COMPARE_DEFAULT_OUT = ".tmb/paper-review/<commit>/<paper's repo path>/compare/<base commit>/";

type PaperCompareInput = PaperReviewInput & { base: string; basePaper: string };

/** One side's evaluation, a refusal naming the side and the commit asked for. */
function comparedSide(input: PaperReviewInput, side: "base" | "commit"): ComparedSide {
  let evaluated: Evaluation;
  try {
    evaluated = evaluateAt(input);
  } catch (error) {
    if (error instanceof HandlerError) throw new HandlerError(error.code, `the ${side} side, ${input.commit}, cannot be read: ${error.message}`);
    throw error;
  }
  const { read, structure, evaluation, findings, claims } = evaluated;
  return { commit: read.tree.commit, paper: read.paper, registry: structure.registry, claims, verdicts: evaluation.verdicts, evidence: evaluation.evidence, graph: structure.graph, findings };
}

/** Both sides evaluated from git as paper_evaluate does, compared; writes nothing. */
function comparePaper(input: PaperCompareInput): PaperReviewResult<PaperCompareSummary> {
  const before = comparedSide({ ...input, commit: input.base, paper: input.basePaper }, "base");
  const after = comparedSide(input, "commit");
  const comparison = comparePaperReviews(before, after);
  const out = input.out ?? path.posix.join(defaultOutOf(after.commit, after.paper, "compare"), before.commit);
  const summary: PaperCompareSummary = { before: comparison.before, after: comparison.after, out, ...comparisonCounts(comparison) };
  return {
    summary,
    files: new Map([
      [COMPARISON_FILE, json(comparison)],
      [COMPARISON_REPORT_FILE, renderComparison(comparison)],
    ]),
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
  paper: { type: "string", description: "Repo path of the paper, read at commit: LaTeX when it ends in .tex, with its \\input and \\include files and .bib files, else Markdown.", pattern: NOT_BLANK },
  registry: { type: "string", description: "Repo path of the claim registry, read at commit; default claims.json in the paper's folder.", pattern: NOT_BLANK },
  vocabulary: {
    type: "string",
    description: "Repo path of a keys file, as rules_scan's: a markdown table headed | key | aliases | retired |. With it, retired names in the paper are findings.",
    pattern: NOT_BLANK,
  },
  out: { type: "string", description: `Folder to write to, from the repo; default ${DEFAULT_OUT}`, pattern: NOT_BLANK },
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

export const paperCompareSchema: InputSchema = {
  type: "object",
  properties: {
    ...COMMON_PROPERTIES,
    commit: { type: "string", description: "The commit, branch or tag compared to; default the base branch's tip.", pattern: NOT_BLANK },
    base: { type: "string", description: "The commit, branch or tag to compare from, any commit-ish git resolves.", pattern: NOT_BLANK },
    base_paper: { type: "string", description: "Repo path of the paper at base, when it was renamed since; default paper.", pattern: NOT_BLANK },
    out: { type: "string", description: `Folder to write to, from the repo; default ${COMPARE_DEFAULT_OUT}`, pattern: NOT_BLANK },
  },
  required: ["paper", "base"],
  additionalProperties: false,
};

type Named = { repo?: string; commit?: string; paper: string; registry?: string; vocabulary?: string; out?: string; since?: string; base?: string; base_paper?: string };

function targetOf(store: Store, context: OperationContext, named: Named, cutting: string): { dir: string; commit: string } {
  const target = resolveRepo(store, context.projectDir, named.repo);
  if (named.commit !== undefined) return { dir: target.dir, commit: named.commit };
  if (target.baseBranch === null) throw new HandlerError("refused", noBaseBranch(target.name));
  return { dir: target.dir, commit: knownBase(target.dir, null, target.baseBranch, cutting) };
}

export function paperScan(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperScanSummary {
  const named = validateInput<Named>("paper_scan", paperScanSchema, input);
  const { dir, commit } = targetOf(store, context, named, "the paper scan");
  const result = scanPaper({ dir, commit, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out });
  writePaperReview(dir, result);
  return result.summary;
}

export function paperEvaluate(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperEvaluateSummary {
  const named = validateInput<Named>("paper_evaluate", paperEvaluateSchema, input);
  const { dir, commit } = targetOf(store, context, named, "the paper evaluation");
  const result = evaluatePaper({ dir, commit, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out, since: named.since });
  writePaperReview(dir, result);
  return result.summary;
}

export function paperCompare(store: Store, _actor: Actor, input: unknown, context: OperationContext): PaperCompareSummary {
  const named = validateInput<Named & { base: string }>("paper_compare", paperCompareSchema, input);
  const { dir, commit } = targetOf(store, context, named, "the paper comparison");
  const result = comparePaper({ dir, commit, paper: named.paper, registry: named.registry, vocabulary: named.vocabulary, out: named.out, base: named.base, basePaper: named.base_paper ?? named.paper });
  const out = outFolderIn(dir, result.summary.out, COMPARE_DEFAULT_OUT);
  mkdirSync(out, { recursive: true });
  for (const [file, text] of result.files) writeFileSync(path.join(out, file), text);
  return result.summary;
}
