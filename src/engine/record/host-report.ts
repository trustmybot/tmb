// What a host that tmb started itself reported of its run on its own output (trustmybot/tmb#802).
import type { ModelUsage, ToolUse } from "./usage.ts";
import type { AmountSource, StopCause } from "./values.ts";

/** One kind of event of the host's output: how many came, and those kept as read, with long texts cut. */
export type HostEvents = { count: number; kept: unknown[] };

/** The cost the host itself names for the run; never tmb's own figure, which is the run's `amount`. */
export type VendorReportedCost = { amount: number; currency: string };

/** That cost as a run gives it, naming its source. */
export type SourcedVendorCost = { source: Extract<AmountSource, "vendor_reported"> } & VendorReportedCost;

/** The cost a stored `host_report` names; null when there is no report or it names none. */
export function vendorReportedCostOf(hostReport: string | null): SourcedVendorCost | null {
  const cost = hostReport === null ? null : (JSON.parse(hostReport) as Partial<HostReport>).vendorReportedCost;
  return cost ? { source: "vendor_reported", amount: cost.amount, currency: cost.currency } : null;
}

/** The host's report as `runs.host_report` holds it. A field the host does not name is null. */
export type HostReport = {
  hostSessionId: string | null;
  /** Every model the host says answered. */
  models: string[];
  /** Per model, the tokens in every class the host names, under the host's own names; `model` is null when the host names none. */
  tokens: ({ model: string | null } & Record<string, unknown>)[];
  vendorReportedCost: VendorReportedCost | null;
  turns: number | null;
  durationMs: number | null;
  timeToFirstTokenMs: number | null;
  stopReason: string | null;
  /** How the host says the run ended, in its own word. */
  status: string | null;
  isError: boolean | null;
  error: string | null;
  serviceTier: string | null;
  /** Where the host says the API key it signed in with came from, in its own word; absent when its output says nothing of it. */
  apiKeySource?: string | null;
  /** The host's events by kind; prompts, answers and tool results are counted and not kept. */
  events: Record<string, HostEvents>;
};

/** What the process that ran the host saw of it. */
export type HostProcess = { exitCode: number; signal: string | null; wallMs: number };

export type HostToolCounts = { toolCalls: number; tools: Record<string, ToolUse> };

/** The host's report, with what of it the run's own columns may take. */
export type HostRunReading = {
  report: HostReport;
  /** The run's final answer, for whoever started the host; it is not stored. */
  answer: string | null;
  /** The model that did the work; null when the host names none. */
  model: string | null;
  /** The provider that served `model`, in the host's own word (trustmybot/tmb#838); null when its output names none. */
  provider: string | null;
  /** The tokens in the record's four classes, each entry's model null when the host names none. */
  usage: (Omit<ModelUsage, "model"> & { model: string | null })[] | null;
  tools: HostToolCounts | null;
  /** The calls made inside another tool's call, which the host's transcript does not count; part of `tools` too. */
  nestedTools: HostToolCounts | null;
  /** Why the run ended before its work did, when the host or whoever started it knows; it wins over what its exit says. */
  stop?: { cause: StopCause; detail: string };
};
