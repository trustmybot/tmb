// What a host that tmb started itself reported of its run on its own output (trustmybot/tmb#802).
import type { ModelUsage, ToolUse } from "./usage.ts";
import type { AmountSource, StopCause } from "./values.ts";

/** The cost the host itself names for the run; never tmb's own figure, which is the run's `amount`. */
export type VendorReportedCost = { amount: number; currency: string };

/** That cost as a run gives it, naming its source. */
export type SourcedVendorCost = { source: Extract<AmountSource, "vendor_reported"> } & VendorReportedCost;

/** The cost a stored `host_report` names; null when there is no report or it names none. */
export function vendorReportedCostOf(hostReport: string | null): SourcedVendorCost | null {
  const cost = hostReport === null ? null : (JSON.parse(hostReport) as Partial<HostReport>).vendorReportedCost;
  return cost ? { source: "vendor_reported", amount: cost.amount, currency: cost.currency } : null;
}

/** What the host said of the run as a whole; the run keeps only the cost of it. What the host does not name is null. */
export type HostReport = {
  hostSessionId: string | null;
  vendorReportedCost: VendorReportedCost | null;
  isError: boolean | null;
  error: string | null;
};

/** What the process that ran the host saw of it. */
export type HostProcess = { exitCode: number; signal: string | null };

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
