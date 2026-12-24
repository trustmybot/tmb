// What the runs and sessions of a period cost, and which of their tokens have no amount: the one query
// for it. A run and the main agent's session are separate lines, never counted twice, since a
// session's cost leaves out its runs.
import { type Amount, type AmountLine, amountOf, listPriceSourceOf, type ListPriceSource, storedAmountOf } from "./amounts.ts";
import type { EventLog } from "./event-log.ts";
import type { PriceRepository } from "./prices.ts";
import { type ModelUsage, runCostOf } from "./usage.ts";
import type { Billing } from "./values.ts";

/** The run or session tokens belong to. A session's `sessionId` is its own id, a run's is the session that started it. */
export type CostSource = { of: "run" | "session"; id: string; role: string; host: string | null; taskId: string | null; sessionId: string | null };

/** What one model cost on one UTC day in one run or session, in the vendor's currency, and whether that is computed or an estimate. */
export type CostLine = Omit<AmountLine, "prices"> & CostSource & { source: ListPriceSource };

/** Tokens with no amount, and why. `model` is null when nothing was measured; `day` is null when the usage does not say its days. */
export type CostGap = CostSource & { model: string | null; day: string | null; why: "not_measured" | "not_split" | "before_first_price" | "no_price" };

/** UTC days as YYYY-MM-DD, both included; one left out is no bound. */
export type CostPeriod = { from?: string; to?: string };

export type CostAmounts = { lines: CostLine[]; missing: CostGap[] };

type SourceRow = {
  id: string;
  role: string;
  host: string | null;
  task_id: string | null;
  session_id: string | null;
  started_day: string;
  ended_at: string | null;
  cost: string | null;
  amount: string | null;
  billing: Billing | null;
};

/** The UTC day of a start; a time SQLite cannot read keeps its first ten characters, so its row is never left out. */
const STARTED_DAY = "coalesce(date(started_at), substr(started_at, 1, 10)) AS started_day";
const SOURCES = {
  run: `SELECT id, role, host, task_id, session_id, ${STARTED_DAY}, ended_at, cost, amount, billing FROM runs`,
  session: `SELECT id, role, host, NULL AS task_id, id AS session_id, ${STARTED_DAY}, ended_at, cost, amount, billing FROM sessions`,
} as const;

/** The amount of a cost with at least one model, as stored; one the record holds none for is computed now. Usage without parts is never priced, whatever is stored. */
function amountOfRow(prices: PriceRepository, cost: ModelUsage[], stored: string | null): Amount {
  const split = new Set(cost.filter((usage) => usage.parts !== undefined).map((usage) => usage.model));
  const { lines, missing } = storedAmountOf(stored) ?? prices.priced(cost)!;
  const notSplit = amountOf(cost, [])!.missing.filter((gap) => gap.why === "not_split");
  return { lines: lines.filter((line) => split.has(line.model)), missing: [...notSplit, ...missing.filter((gap) => gap.why !== "not_split" && split.has(gap.model))] };
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Each run's and session's cost per model and UTC day, by day, then `of`, id and model, and every gap.
 * A sum over `lines` is only whole when no gap falls in the same period. A gap with no day of its own
 * falls on the day its run or session started, though its tokens may be of later days. Each line names
 * its source: a sum over lines of both sources adds computed amounts to estimates. The cost a host
 * reports itself is in no line.
 */
export function costAmounts(log: EventLog, prices: PriceRepository, { from, to }: CostPeriod = {}): CostAmounts {
  const inPeriod = (day: string): boolean => (from === undefined || day >= from) && (to === undefined || day <= to);
  const lines: CostLine[] = [];
  const missing: (CostGap & { countedOn: string })[] = [];
  for (const kind of ["run", "session"] as const) {
    for (const row of log.db.query(SOURCES[kind]).all() as SourceRow[]) {
      const source: CostSource = { of: kind, id: row.id, role: row.role, host: row.host, taskId: row.task_id, sessionId: row.session_id };
      const cost = runCostOf(row.cost);
      if (cost === null || cost.length === 0) {
        if (row.ended_at !== null) missing.push({ ...source, model: null, day: null, why: "not_measured", countedOn: row.started_day });
        continue;
      }
      const amount = amountOfRow(prices, cost, row.amount);
      lines.push(...amount.lines.map(({ prices: _prices, ...line }) => ({ ...source, ...line, source: listPriceSourceOf(row.billing) })));
      missing.push(...amount.missing.map(({ model, day, why }) => ({ ...source, model, day: day ?? null, why, countedOn: day ?? row.started_day })));
    }
  }
  return {
    lines: lines.filter((line) => inPeriod(line.day)).sort((a, b) => compare(a.day, b.day) || compare(a.of, b.of) || compare(a.id, b.id) || compare(a.model, b.model)),
    missing: missing
      .filter((gap) => inPeriod(gap.countedOn))
      .sort((a, b) => compare(a.countedOn, b.countedOn) || compare(a.of, b.of) || compare(a.id, b.id) || compare(a.model ?? "", b.model ?? ""))
      .map(({ countedOn: _countedOn, ...gap }) => gap),
  };
}
