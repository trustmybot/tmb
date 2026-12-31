// The Runs & Gates page: its list, its totals and the gate's decisions.
import type { UsageAmount } from "./amounts.ts";
import type { FailedRemoteCheck } from "./checks.ts";
import type { ModelTokens } from "./figures.ts";
import type { Row } from "./rows.ts";
import type { Intent, NamedSession } from "./work.ts";

/** GET /api/run-totals: how many rows each list of Runs & Gates has before its limit cuts it, and how many of `runs` were started in no conversation, which no row of Conversations counts. */
export type RunTotals = { runs: number; conversations: number; runsInNoConversation: number; days: number; checks: number; failedChecks: number; gateDecisions: number };

/** How many runs, those of them with no cost, the tokens per model, and what those same tokens cost. */
export type SummedRuns = { runs: number; unmeasured: number; tokens: ModelTokens[]; amount: UsageAmount };

/** One session of a conversation; `host_session_id` is its host's own id for it. */
export type SessionMeasures = SummedRuns & { id: string; host_session_id: string; started_at: string; ended_at: string | null };

/** GET /api/run-measures/conversations: a conversation, by its own `id` and as it is named now, when any of its sessions last wrote to the record, and its sessions, newest first. */
export type ConversationMeasures = NamedSession & SummedRuns & { id: string; last_event_at: string; sessions: SessionMeasures[] };

export type RunKind = "run" | "check" | "remote_check";

/** How many rows hold these values, for the page's menus to count, each value under the field's name in the list's rows. */
export type OfferedRuns = { kind: RunKind; role: string | null; status: string; ending: string | null; host: string | null; billings: readonly string[]; intents: readonly Intent[]; count: number };

/** GET /api/run-list: one page of the agent runs, check runs and failed remote checks the filters keep, sorted over the whole record. */
export type RunListPage = {
  rows: Array<{ kind: Exclude<RunKind, "remote_check">; row: Row } | { kind: "remote_check"; row: FailedRemoteCheck }>;
  /** How many rows the filters keep, over every page. */
  matching: number;
  /** The rows the search, the Model menu and the filters no menu offers leave, which the other menus count. */
  offered: OfferedRuns[];
  /** Every intent of the record, for the filter to name. */
  intents: Intent[];
};

/** GET /api/gate-decisions: one page of the gate's decisions, searched and sorted over the whole record; `matching` counts those the search keeps, over every page. */
export type GateDecisionPage = { rows: Row[]; matching: number };
