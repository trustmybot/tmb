// The shapes the paper review writes: its findings by layer, each claim's final verdict with its
// reason chain, the judgment items, the summaries paper_scan and paper_evaluate return, and the
// comparison of two commits' results paper_compare writes.
import type { EvidenceValue } from "./evidence.ts";
import type { ArgumentGraph, GraphEdge, NodeKind } from "./graph.ts";
import type { NormSource } from "./norms.ts";
import type { AnsweredDefeater, ChainLink, ClaimVerdict, DefeaterState, SentenceNotVerified, SentenceStatusOf, UnansweredDefeater, Verdict, WrongNumberOn } from "./propagation.ts";
import type { NumberMatch } from "./prose.ts";
import type { ClaimKind, ClaimRegistry, DefeaterRaiser, RegistryVersion, SentenceConfirmation } from "./registry.ts";

export const LAYERS = ["structural", "semantic", "norm"] as const;
export type Layer = (typeof LAYERS)[number];

/** The rules scan's checks the paper review reuses on the paper's lines. */
export const MECHANICAL_TYPES = ["missing_path", "count_mismatch", "retired_name"] as const;

export const CLAIM_STATUSES = ["supported_accepted", "supported_not_accepted", "refuted", "untested"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** A finding of any layer as the review writes it: its type (a norm's id in the norm layer) and the paper's lines. */
/** `files`, set for a LaTeX paper that reads other files, names the file of each of `lines`. */
export type LayeredFinding = { layer: Layer; type: string; subject: string; detail: string; lines: number[]; files?: string[] };
export const JUDGMENT_KINDS = ["untagged_claim_sentence", "unverified_sentence"] as const;
export type JudgmentKind = (typeof JUDGMENT_KINDS)[number];
/**
 * A sentence a person must judge, listed and counted, never judged by code: an untagged sentence holding a
 * claim marker (section 6), or a tagged sentence no person has confirmed and no heuristic flags (section 8).
 */
/** `file`, set when a LaTeX paper's included file holds the line, names that file. */
export type JudgmentItem = { kind: JudgmentKind; line: number; file?: string; text: string; detail: string };
export type OverriddenFinding = { norm: string; source: NormSource; subject: string; detail: string; lines: number[]; files?: string[]; overriddenBy: string };

/**
 * Who raised a defeater on a claim: the author or the reviewing agent, from its registry entry; null for a factor
 * a comparison's conditions differ in, which code found (section 10.1).
 */
export type RaisedBy = { raisedBy: DefeaterRaiser | null };

export type ClaimReview = {
  id: string;
  status: ClaimStatus;
  verdict: Verdict;
  accepted: boolean;
  /** Null for a claim the registry does not hold, such as a tag naming no registry claim. */
  fingerprint: string | null;
  chain: ChainLink[];
  unansweredDefeaters: (UnansweredDefeater & RaisedBy)[];
  answeredDefeaters: (AnsweredDefeater & RaisedBy)[];
  /** The claim's own tagged sentences, each with its status and why. */
  sentences: SentenceStatusOf[];
  /** The sentences, on the claim or beneath it, that keep it from being accepted. */
  sentencesNotVerified: SentenceNotVerified[];
  /** The numbers written wrong, on the claim or beneath it, that keep it from being accepted. */
  wrongNumbers: WrongNumberOn[];
  /** The claim's confirmations that match none of its tagged sentences. */
  staleConfirmations: SentenceConfirmation[];
  numbers: NumberMatch[];
};

/** How many entries a coverage line counts, and their ids in code-point order. */
export type CoverageCount = { count: number; ids: string[] };

/** A literal number a claim's predicate holds as a bound: a person's call, never data. `field` is where it sits, such as upper or operands[1]. */
export type ThresholdToConfirm = { claim: string; op: string; field: string; value: number };

/**
 * How much of the paper the registry covers, from the registry and the structural result alone.
 * `noNumberCompared` needs the data, so only paper_evaluate holds it. It reports and changes no verdict.
 */
export type RegistryCoverage = {
  claimsByKind: Record<ClaimKind, CoverageCount>;
  withSubClaims: CoverageCount;
  withoutDefeaters: CoverageCount;
  defeaters: CoverageCount;
  /** The defeaters the paper's author raised, those with no raisedBy included. */
  defeatersRaisedByAuthor: CoverageCount;
  /** The defeaters the reviewing agent raised: a model's judgment, not a finding of code (section 10.12). */
  defeatersRaisedByAgent: CoverageCount;
  /** Named answeredBy, not judged: whether that claim answers the defeater needs the verdicts. */
  defeatersNamingAnsweredBy: CoverageCount;
  defeatersAnsweredByDecision: CoverageCount;
  /** Answer text alone: shown, and still blocking acceptance. */
  defeatersResponded: CoverageCount;
  defeatersOpen: CoverageCount;
  unlabelledEvidence: CoverageCount;
  taggedOnNoSentence: CoverageCount;
  taggedOnSeveralSentences: CoverageCount;
  /** lowest_of and highest_of claims with no over: a comparison set nobody derived from the data (section 10.3). */
  superlativesWithoutOver: CoverageCount;
  /** `count` counts the tagged sentences; `ids` the claims they are tagged with. */
  sentencesVerified: CoverageCount;
  sentencesMismatched: CoverageCount;
  sentencesUnverified: CoverageCount;
  /** `count` counts the confirmations matching no tagged sentence; `ids` the claims holding them. */
  staleConfirmations: CoverageCount;
  noNumberCompared?: CoverageCount;
  /** Comparison claims that name no factor in varies, so their design is undeclared (section 10.1). */
  comparisonsWithoutVaries: CoverageCount;
  /** Comparison claims left unchecked because the registry declares no norms.factors; none when it declares them. */
  comparisonsWithoutFactors: CoverageCount & { declared: boolean };
  /** The registry's defined terms (section 10.4); `declared` is false when it lists none. */
  terms: CoverageCount & { declared: boolean };
  /** Claims whose sentences, or the headings above them, call an analysis planned or exploratory and that name no analysis (section 10.5); `declared` is whether norms.analyses names a plan. */
  labelledWithoutAnalysis: CoverageCount & { declared: boolean };
  /** `count` counts the bounds; `ids` the claims holding them. */
  thresholdsToConfirm: CoverageCount & { bounds: ThresholdToConfirm[] };
};

export type PaperScanSummary = {
  commit: string;
  committedAt: string;
  paper: string;
  registry: string;
  /** Null when the registry names a version the tool does not read; that is a structural finding. */
  registryVersion: RegistryVersion | null;
  vocabulary: string | null;
  out: string;
  claims: { registered: number; inGraph: number; leftOut: string[] };
  findings: Record<Layer, number>;
  types: Record<string, number>;
  norms: { findings: number; skipped: string[]; overridden: number };
  judgmentItems: number;
  /** How many of the registry's defeaters the author and the reviewing agent raised. */
  defeaters: { raisedByAuthor: number; raisedByAgent: number };
  coverage: RegistryCoverage;
};

/** The claims whose fingerprint differs between two runs, and those only one run has, each in id order. */
export type ClaimChanges = { changed: string[]; added: string[]; removed: string[] };

export type SinceChanges = ClaimChanges & { out: string; commit: string };

export type PaperEvaluateSummary = PaperScanSummary & {
  dataFiles: string[];
  verdicts: Record<ClaimStatus, number>;
  since: SinceChanges | null;
};

/** One commit's paper_evaluate result, as paper_compare reads it. */
export type ComparedSide = {
  commit: string;
  paper: string;
  registry: ClaimRegistry;
  claims: readonly ClaimReview[];
  /** Each claim's verdict from its own predicate and evidence, before propagation. */
  verdicts: readonly ClaimVerdict[];
  evidence: readonly EvidenceValue[];
  graph: ArgumentGraph;
  findings: readonly LayeredFinding[];
};

export type Change<T> = { before: T; after: T };
/** A registry entry field by name; null where the entry does not hold it. */
export type FieldChange = { field: string } & Change<unknown>;
export type OperandValue = { value: number | string } | { unresolved: string };
/** Null on the side where the claim's predicate does not name the operand. */
export type OperandChange = { id: string } & Change<OperandValue | null>;
/** Null on the side where the defeater is not on the claim. */
export type DefeaterChange = { id: string } & Change<DefeaterState | null>;

/** A claim on both sides that differs: each part holds its difference, empty or null where it does not differ. */
export type ClaimChange = {
  id: string;
  fingerprint: Change<string | null>;
  entry: FieldChange[];
  sentences: { added: SentenceStatusOf[]; removed: SentenceStatusOf[] };
  operands: OperandChange[];
  defeaters: DefeaterChange[];
  subClaims: { added: string[]; removed: string[] };
  verdict: Change<Verdict> | null;
  finalVerdict: Change<Verdict> | null;
  accepted: Change<boolean> | null;
};

/** A claim on both sides whose final verdict or acceptance differs, with both values of each. */
export type ClaimFlip = { id: string; finalVerdict: Change<Verdict>; accepted: Change<boolean> };

export type GraphNodeId = { id: string; kind: NodeKind };

export type PaperComparison = {
  before: { commit: string; paper: string };
  after: { commit: string; paper: string };
  claims: { added: string[]; removed: string[]; changed: ClaimChange[]; unchanged: string[] };
  flips: ClaimFlip[];
  graph: { nodes: { added: GraphNodeId[]; removed: GraphNodeId[] }; edges: { added: GraphEdge[]; removed: GraphEdge[] } };
  findings: { appeared: LayeredFinding[]; gone: LayeredFinding[] };
};

export type ComparisonCounts = {
  claims: { added: number; removed: number; changed: number; unchanged: number };
  flips: number;
  nodes: { added: number; removed: number };
  edges: { added: number; removed: number };
  findings: { appeared: number; gone: number };
};

export type PaperCompareSummary = ComparisonCounts & { before: { commit: string; paper: string }; after: { commit: string; paper: string }; out: string };
