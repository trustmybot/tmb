// The filters and the sort of the Runs & Gates page: which of the record's agent runs, check runs and
// failed remote checks its address keeps, as its list, Per Session and Per Day reads take them, and
// the page of them the list shows. The page's own menus (web/views/runs) name the same fields.
import { isInTimeRange, parseTimeRange, type TimeRange } from "../../local-times.ts";
import type { AmountTotal } from "./amounts.ts";
import { type Intent, keepsIntents } from "./intents.ts";
import { type DimensionValues, hasFilters, type InsightFilters, MODEL_DIMENSIONS, NO_FILTERS, parseChosen, parseFilters, passesFilters, PeriodError } from "./insights.ts";

/** The values chosen per field, null for "names none"; an empty list, or an empty search, keeps every run. */
export type RunFilters = InsightFilters & {
  kind: Array<string | null>;
  outcome: Array<string | null>;
  /** How a remote check ended: no agent run has such an ending, so any choice keeps none. */
  endedAs: Array<string | null>;
  host: Array<string | null>;
  /** Why a run stopped: no check has a cause, so any choice keeps none. */
  stopCause: Array<string | null>;
  /** The days, or the hour, a row started in, at `tzOffset` minutes east of UTC. */
  started: (TimeRange & { tzOffset: number }) | null;
  search: string;
};

export const NO_RUN_FILTERS: RunFilters = { ...NO_FILTERS, kind: [], outcome: [], endedAs: [], host: [], stopCause: [], started: null, search: "" };

/** The range `started` names, null when it names none; throws PeriodError for one that is no range, never keeping every row in its place. */
function parseStarted(text: string | null, tzOffset: number): RunFilters["started"] {
  if (!text) return null;
  const range = parseTimeRange(text);
  if (range === null) throw new PeriodError(`started must be a day, YYYY-MM-DD, two days with .. between them, or an hour, YYYY-MM-DDTHH, got ${JSON.stringify(text)}`);
  return { ...range, tzOffset };
}

/** The filters the address's parameters name, each value repeated under its field's, `q` the search, `started` read at `tzOffset` minutes east of UTC. */
export function parseRunFilters(params: URLSearchParams, tzOffset = 0): RunFilters {
  const chosen = (name: string) => parseChosen(params.getAll(name));
  return {
    ...parseFilters((name) => params.getAll(name)),
    kind: chosen("kind"),
    outcome: chosen("outcome"),
    endedAs: chosen("ended_as"),
    host: chosen("host"),
    stopCause: chosen("stop_cause"),
    started: parseStarted(params.get("started"), tzOffset),
    search: (params.get("q") ?? "").trim().toLowerCase(),
  };
}

export const hasRunFilters = (filters: RunFilters): boolean =>
  hasFilters(filters) || filters.search !== "" || filters.started !== null || [filters.kind, filters.outcome, filters.endedAs, filters.host, filters.stopCause].some((chosen) => chosen.length > 0);

export type RunKind = "run" | "check" | "remote_check";

/** What the filters read of one row: its values as the list shows them, and the texts the search looks in. */
export type FilteredRun = {
  kind: RunKind;
  dimensions: DimensionValues;
  outcome: string;
  /** How a remote check ended, null while that is not known and for every other kind. */
  ending: string | null;
  host: string | null;
  /** Why it stopped, null for a run that names no cause and for every other kind. */
  stopCause: string | null;
  /** When a run started; for a remote check, when it ended. */
  startedAt: string | null;
  /** Those of its task's issue; for a remote check, of its pull request. */
  intents: readonly Intent[];
  texts: readonly unknown[];
};

const holds = (chosen: ReadonlyArray<string | null>, value: string | null) => chosen.length === 0 || chosen.includes(value);

const found = (row: FilteredRun, search: string) =>
  row.texts
    .map((text) => text ?? "")
    .join(" ")
    .toLowerCase()
    .includes(search);

/** Whether a filter of the Model menu or a billing is chosen: only an agent run has either, so any choice keeps no other kind. */
const choosesModelOrBilling = (filters: RunFilters) => [...MODEL_DIMENSIONS, "billing" as const].some((d) => filters[d].length > 0);

/** Whether a row passes the filters no menu offers, which only a link or an address names. */
const passesLinked = (row: FilteredRun, { started, stopCause }: RunFilters) =>
  (started === null || isInTimeRange(started, row.startedAt, started.tzOffset)) && (stopCause.length === 0 || (row.kind === "run" && stopCause.includes(row.stopCause)));

export function passesRunFilters(row: FilteredRun, filters: RunFilters): boolean {
  if (!holds(filters.kind, row.kind) || !found(row, filters.search) || !passesLinked(row, filters) || !keepsIntents(row.intents, filters.intent)) return false;
  if (row.kind !== "run" && choosesModelOrBilling(filters)) return false;
  if (row.kind === "remote_check") return holds(filters.endedAs, row.ending) && [filters.role, filters.outcome, filters.host].every((chosen) => chosen.length === 0);
  return filters.endedAs.length === 0 && holds(filters.outcome, row.outcome) && holds(filters.host, row.host) && passesFilters(row.dimensions, filters);
}

/** One row of the list before its page is cut: what the filters read of it, and what else it sorts by. */
export type ListedRun = FilteredRun & {
  id: string;
  title: string | null;
  durationMs: number | null;
  /** The name of the planner's session it ran under, null for none and left out for a remote check; read only when the list sorts by it. */
  planner?: () => string | null;
  /** Read from the stored usage only when the list sorts by them. */
  tokens: () => number | null;
  amount: () => AmountTotal[];
};

type SortValue = string | number | null;

/** Each column the list sorts by, under the key the page's address gives it. */
const SORT_VALUES = {
  kind: (row) => row.kind,
  role: (row) => row.dimensions.role,
  status: (row) => row.outcome,
  task_title: (row) => row.title,
  model: (row) => row.dimensions.model,
  host: (row) => row.host,
  planner: (row) => row.planner?.() ?? null,
  tokens: (row) => row.tokens(),
  duration: (row) => row.durationMs,
  started_at: (row) => (row.startedAt === null ? null : Date.parse(row.startedAt)),
} satisfies Record<string, (row: ListedRun) => SortValue>;

export type RunSort = { key: keyof typeof SORT_VALUES | "amount"; desc: boolean };

const NEWEST_FIRST: RunSort = { key: "started_at", desc: true };

/** The sort the address's parameters name; newest first when they name none the list has. */
export function parseRunSort(params: URLSearchParams): RunSort {
  const key = params.get("sort") ?? "";
  return key === "amount" || Object.hasOwn(SORT_VALUES, key) ? { key: key as RunSort["key"], desc: params.get("order") !== "asc" } : NEWEST_FIRST;
}

const NAMES = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** A row without a value counts as the lowest. */
function compareValues(a: SortValue, b: SortValue): number {
  if (a === null || b === null) return Number(a !== null) - Number(b !== null);
  return typeof a === "number" && typeof b === "number" ? a - b : NAMES.compare(String(a), String(b));
}

/** By currency code first, as two currencies are never compared, then by the low end and the high end. */
function compareAmounts(a: readonly AmountTotal[], b: readonly AmountTotal[]): number {
  for (const [i, total] of a.entries()) {
    const other = b[i];
    if (other === undefined) return 1;
    const order = total.currency.localeCompare(other.currency) || total.low - other.low || total.high - other.high;
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

/** The rows in the sort's order, a row with no amount last in both directions; rows that tie stay newest first. */
function sorted(rows: readonly ListedRun[], { key, desc }: RunSort): ListedRun[] {
  const direction = desc ? -1 : 1;
  const newestFirst = rows
    .map((row) => ({ row, at: SORT_VALUES.started_at(row) }))
    .sort((a, b) => compareValues(b.at, a.at) || b.row.id.localeCompare(a.row.id))
    .map(({ row }) => row);
  if (key === "amount") {
    return newestFirst
      .map((row) => ({ row, totals: row.amount() }))
      .sort((a, b) => Number(a.totals.length === 0) - Number(b.totals.length === 0) || direction * compareAmounts(a.totals, b.totals))
      .map(({ row }) => row);
  }
  return newestFirst
    .map((row) => ({ row, value: SORT_VALUES[key](row) }))
    .sort((a, b) => direction * compareValues(a.value, b.value))
    .map(({ row }) => row);
}

/** How many rows of Runs & Gates one read of its list answers, agent runs, check runs and remote checks alike. */
export const RUN_PAGE_SIZE = 100;

/** How many rows hold these values, for the page's menus to count, each value under the field's name in the list's rows. */
export type OfferedRuns = { kind: RunKind; role: string | null; status: string; ending: string | null; host: string | null; billings: readonly string[]; intents: readonly Intent[]; count: number };

export type RunPage = {
  page: ListedRun[];
  /** How many rows the filters keep, over every page. */
  matching: number;
  /** How many rows there are without a filter. */
  total: number;
  /** The rows the search, the Model menu and the filters no menu offers leave, which the other menus count. */
  offered: OfferedRuns[];
};

function offeredOf(rows: readonly ListedRun[], filters: RunFilters): OfferedRuns[] {
  const { vendor, family, model, effort } = filters;
  const byModel: RunFilters = { ...NO_RUN_FILTERS, vendor, family, model, effort };
  const groups = new Map<string, OfferedRuns>();
  for (const row of rows) {
    if (!found(row, filters.search) || !passesLinked(row, filters) || (row.kind === "run" && !passesRunFilters(row, byModel))) continue;
    const values = { kind: row.kind, role: row.dimensions.role, status: row.outcome, ending: row.ending, host: row.host, billings: row.dimensions.billing === null ? [] : [row.dimensions.billing], intents: row.intents };
    const key = JSON.stringify(Object.values(values));
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { ...values, count: 1 });
    else group.count += 1;
  }
  return [...groups.values()];
}

/** The page of `rows` that starts at `offset` once every row is filtered and sorted. */
export function pageOfRuns(rows: readonly ListedRun[], { filters, sort, offset }: { filters: RunFilters; sort: RunSort; offset: number }): RunPage {
  const kept = rows.filter((row) => passesRunFilters(row, filters));
  return { page: sorted(kept, sort).slice(offset, offset + RUN_PAGE_SIZE), matching: kept.length, total: rows.length, offered: offeredOf(rows, filters) };
}
