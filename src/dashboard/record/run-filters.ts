// The filters of the Runs & Gates page, as its list, Per Session and Per Day reads take them: which of
// the record's agent runs the page's address keeps. The page's own filters (web/views/runs) name the
// same fields, for the check runs and remote checks no read here holds.
import { type DimensionValues, hasFilters, type InsightFilters, NO_FILTERS, parseChosen, parseFilters, passesFilters } from "./insights.ts";

/** The values chosen per field, null for "names none"; an empty list, or an empty search, keeps every run. */
export type RunFilters = InsightFilters & {
  kind: Array<string | null>;
  outcome: Array<string | null>;
  /** How a remote check ended: no agent run has such an ending, so any choice keeps none. */
  endedAs: Array<string | null>;
  host: Array<string | null>;
  search: string;
};

export const NO_RUN_FILTERS: RunFilters = { ...NO_FILTERS, kind: [], outcome: [], endedAs: [], host: [], search: "" };

/** The filters the address's parameters name, each value repeated under its field's, `q` the search. */
export function parseRunFilters(params: URLSearchParams): RunFilters {
  const chosen = (name: string) => parseChosen(params.getAll(name));
  return {
    ...parseFilters((name) => params.getAll(name)),
    kind: chosen("kind"),
    outcome: chosen("outcome"),
    endedAs: chosen("ended_as"),
    host: chosen("host"),
    search: (params.get("q") ?? "").trim().toLowerCase(),
  };
}

export const hasRunFilters = (filters: RunFilters): boolean =>
  hasFilters(filters) || filters.search !== "" || [filters.kind, filters.outcome, filters.endedAs, filters.host].some((chosen) => chosen.length > 0);

/** What the filters read of one agent run: its values as the list shows them, and the texts the search looks in. */
export type FilteredRun = { dimensions: DimensionValues; outcome: string; host: string | null; texts: readonly unknown[] };

const AGENT_RUN = "run";

const holds = (chosen: ReadonlyArray<string | null>, value: string | null) => chosen.length === 0 || chosen.includes(value);

export function passesRunFilters(run: FilteredRun, filters: RunFilters): boolean {
  return (
    holds(filters.kind, AGENT_RUN) &&
    filters.endedAs.length === 0 &&
    holds(filters.outcome, run.outcome) &&
    holds(filters.host, run.host) &&
    passesFilters(run.dimensions, filters) &&
    run.texts
      .map((text) => text ?? "")
      .join(" ")
      .toLowerCase()
      .includes(filters.search)
  );
}
