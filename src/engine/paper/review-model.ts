// The shapes the paper review writes: its findings by layer, each claim's final verdict with its
// reason chain, the judgment items and the summaries paper_scan and paper_evaluate return.
import type { NormSource } from "./norms.ts";
import type { ChainLink, UnansweredDefeater, Verdict } from "./propagation.ts";
import type { NumberMatch } from "./prose.ts";

export const LAYERS = ["structural", "semantic", "norm"] as const;
export type Layer = (typeof LAYERS)[number];

/** The rules scan's checks the paper review reuses on the paper's lines. */
export const MECHANICAL_TYPES = ["missing_path", "count_mismatch", "retired_name"] as const;

export const CLAIM_STATUSES = ["supported_accepted", "supported_not_accepted", "refuted", "untested"] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** A finding of any layer as the review writes it: its type (a norm's id in the norm layer) and the paper's lines. */
export type LayeredFinding = { layer: Layer; type: string; subject: string; detail: string; lines: number[] };
/** An untagged sentence holding a claim marker: listed and counted, never judged (section 6). */
export type JudgmentItem = { line: number; text: string; detail: string };
export type OverriddenFinding = { norm: string; source: NormSource; subject: string; detail: string; lines: number[]; overriddenBy: string };

export type ClaimReview = {
  id: string;
  status: ClaimStatus;
  verdict: Verdict;
  accepted: boolean;
  /** Null for a claim the registry does not hold, such as a tag naming no registry claim. */
  fingerprint: string | null;
  chain: ChainLink[];
  unansweredDefeaters: UnansweredDefeater[];
  numbers: NumberMatch[];
};

export type PaperScanSummary = {
  commit: string;
  committedAt: string;
  paper: string;
  registry: string;
  vocabulary: string | null;
  out: string;
  claims: { registered: number; inGraph: number; leftOut: string[] };
  findings: Record<Layer, number>;
  types: Record<string, number>;
  norms: { findings: number; skipped: string[]; overridden: number };
  judgmentItems: number;
};

/** The claims whose fingerprint differs between two runs, and those only one run has, each in id order. */
export type ClaimChanges = { changed: string[]; added: string[]; removed: string[] };

export type SinceChanges = ClaimChanges & { out: string; commit: string };

export type PaperEvaluateSummary = PaperScanSummary & {
  dataFiles: string[];
  verdicts: Record<ClaimStatus, number>;
  since: SinceChanges | null;
};
