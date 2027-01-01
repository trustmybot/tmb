// The requests models answered, each held once under its host's id, and the usage and amounts they add up to. Like `prices` they are not
// folded from events: writing one makes no event and a rebuild leaves them alone (upgrade-model-requests.ts says why).
import { DAY_MS, MINUTE_MS } from "../platform/index.ts";
import { type Amount, amountOf, amountOfAll, type PriceRow } from "./amounts.ts";
import type { EventLog } from "./event-log.ts";
import { addModels } from "./models.ts";
import type { PriceRepository, UsedModels } from "./prices.ts";
import { packedRequestId, requestIdOf } from "./request-ids.ts";
import { agentIdsOf, isInside } from "./run-agents.ts";
import type { ModelUsage, UsagePart } from "./usage.ts";
import { type ModelRequest, type RequestUsage, usageOf } from "./usage-parts.ts";
import { USAGE_LEFT_OUT_KEY } from "./upgrade-model-requests.ts";
import { assertOneOf, type Billing, BILLINGS, ValueError } from "./values.ts";

/** Who made a request: a run, or the session itself when no run did. `id` is the record's own id of it. */
export type UsageOwner = { of: "run" | "session"; id: string };
/** What the requests of one reading share, in the host's words; null is not known. */
export type RequestConditions = { host: string; provider: string | null; billing: Billing | null };
/**
 * A request to record. `transcript` is set where the host's id is unique only within that transcript. `isTotal` marks tokens of a reading
 * that its host counts beyond the requests it names: they are part of the reading like a request, and no total carried over.
 * `agentId` is the host's own id for the agent that made it, when that is one started inside the run and not the run's own.
 * `mayBeCopy` is true in a fork's transcript where nothing tells its own lines from those it copied.
 */
export type NewModelRequest = ModelRequest & { transcript?: string | null; isTotal?: boolean; agentId?: string; mayBeCopy?: boolean };
/**
 * What a row that is no single request sums. `split`, the requests of one part, and `unsplit`, all of a model's, whose days and conditions
 * nobody knows, are of a usage that came with no requests, as each did before version 81; a reading gives `unnamed`, the tokens its host counts beyond the requests it names.
 */
export type RequestTotal = "split" | "unsplit" | "unnamed";
/** A request as the record holds it, or, with `total` set, the sum of some; `agentId` as on a NewModelRequest. */
export type HeldRequest = ModelRequest & RequestConditions & { transcript: string | null; total: RequestTotal | null; agentId?: string };

type TokenRow = { input: number; output: number; cache_read: number; cache_write: number; cache_write_5m: number | null; cache_write_1h: number | null };
type TimeRow = { first_at: number | null; last_at: number | null };
type SharedRow = { host: string; model: string; provider: string | null; billing: Billing | null; tier: string | null; region: string | null; prompt_over: number | null; prompt_up_to: number | null; agent_id: string | null };
type RequestRow = TokenRow & TimeRow & SharedRow;
type SumRow = RequestRow & { owner: string; is_unsplit: number; place: number | null };
type HeldRow = RequestRow & { group_id: number; run_id: string | null; session_id: string | null };
type TotalRow = TokenRow & { source_id: number; request_id: string; group_id: number; last_at: number | null; model: string };
/** What an owner used, per model, and what that comes to at the prices held now; the amount is null when the prices cannot be read. */
export type Measure = { cost: ModelUsage[]; amount: Amount | null };
/** A Measure whose `amount` is left out until it was asked for. */
type HeldMeasure = { cost: ModelUsage[]; amount?: Amount | null };
/**
 * What an owner used in one local day or hour, which began at `at`; null for tokens whose time nobody knows or that are from before the
 * record's start. `unsplit` has the last use of each total there that nobody could split: when in between its tokens were used is not known.
 */
export type PlacedMeasure = Measure & { at: string | null; unsplit: { model: string; lastAt: string }[] };
/** The local days or hours, `tzOffset` minutes east of UTC, to place usage in, the span of time asked for, and when the record starts: tokens of no known time, or from before that start, are in any span. */
export type Places = { unit: "day" | "hour"; tzOffset: number; from: string; to: string; recordStart: string };
/** A request of a reading with the row it would be. */
type ReadRow = { request: NewModelRequest; row: RequestRow };

/** The most requests of a reading that are looked up one by one; of a longer one, tailOf first finds whether its last ones are enough. */
const ASKED_ONE_BY_ONE = 500;
/** How many of a long reading's last requests tailOf looks up, and how many of those its owner must hold already. */
const TAIL = 200;
const HELD_OF_TAIL = TAIL / 2;

const OWNER_COLUMNS = { run: "run_id", session: "session_id" } as const;
const COUNT_KEYS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
const TOKEN_COLUMNS = ["input", "output", "cache_read", "cache_write"] as const;

const SHARED_SQL = "g.host, g.model, g.provider, g.billing, g.tier, g.region, g.prompt_over, g.prompt_up_to, g.agent_id";
const TOKENS_SQL = `r.input_tokens AS input, r.output_tokens AS output, r.cache_read_tokens AS cache_read, r.cache_write_tokens AS cache_write,
  r.cache_write_5m_tokens AS cache_write_5m, r.cache_write_1h_tokens AS cache_write_1h`;

const HELD_SQL = `SELECT r.group_id, r.first_at, r.last_at, ${TOKENS_SQL}, g.run_id, g.session_id, ${SHARED_SQL}
  FROM model_requests r JOIN usage_groups g ON g.id = r.group_id WHERE r.source_id = ? AND r.request_id = ?`;
const HELD_OF_SQL = {
  run: heldOfSql("run_id"),
  session: heldOfSql("session_id"),
} as const;
const ADD_SQL = `INSERT INTO model_requests (group_id, first_at, last_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  cache_write_5m_tokens, cache_write_1h_tokens, source_id, request_id, total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const CHANGE_SQL = `UPDATE model_requests SET group_id = ?, first_at = ?, last_at = ?, input_tokens = ?, output_tokens = ?, cache_read_tokens = ?,
  cache_write_tokens = ?, cache_write_5m_tokens = ?, cache_write_1h_tokens = ? WHERE source_id = ? AND request_id = ?`;
const REQUESTS_OF_SQL = {
  run: requestsSql("run_id"),
  session: requestsSql("session_id"),
} as const;

const TOTALS_OF_SQL = {
  run: totalsSql("run_id"),
  session: totalsSql("session_id"),
} as const;
const DROP_TOTAL_SQL = "DELETE FROM model_requests WHERE source_id = ? AND request_id = ?";
const DROP_EMPTY_GROUP_SQL = "DELETE FROM usage_groups WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM model_requests WHERE group_id = ?1)";

/** How many requests each group of an owner's own agent holds, from the index alone. */
const COUNTS_SQL = { run: countsSql("run_id"), session: countsSql("session_id") } as const;

const HAS_REQUESTS_SQL = { run: hasRequestsSql("run_id"), session: hasRequestsSql("session_id") } as const;

function hasRequestsSql(column: string): string {
  return `SELECT 1 FROM usage_groups g WHERE g.${column} = ? AND EXISTS (SELECT 1 FROM model_requests r WHERE r.group_id = g.id) LIMIT 1`;
}

function countsSql(column: string): string {
  return `SELECT ${SHARED_SQL}, (SELECT count(*) FROM model_requests r WHERE r.group_id = g.id) AS n FROM usage_groups g WHERE g.${column} = ? AND g.agent_id IS NULL`;
}

function heldOfSql(column: string): string {
  return `SELECT r.source_id, r.request_id, r.group_id, g.run_id, g.session_id, r.first_at, r.last_at, ${TOKENS_SQL}, ${SHARED_SQL}
    FROM usage_groups g JOIN model_requests r ON r.group_id = g.id WHERE g.${column} = ?`;
}

function totalsSql(column: string): string {
  // Their ids begin with `total:` and the owner, so they are found by the table's key, without a look at the owner's many requests.
  return `SELECT r.source_id, r.request_id, r.group_id, r.last_at, g.model, ${TOKENS_SQL}
    FROM request_sources s CROSS JOIN model_requests r ON r.source_id = s.id AND r.request_id > 'total:' || ?1 || ':' AND r.request_id < 'total:' || ?1 || ';'
      JOIN usage_groups g ON g.id = r.group_id WHERE s.transcript IS NULL AND g.${column} = ?1 AND r.total IN ('split', 'unsplit')`;
}

function requestsSql(column: string): string {
  return `SELECT s.transcript, r.request_id, r.total, r.first_at, r.last_at, ${TOKENS_SQL}, ${SHARED_SQL}
    FROM usage_groups g JOIN model_requests r ON r.group_id = g.id JOIN request_sources s ON s.id = r.source_id
    WHERE g.${column} = ? ORDER BY coalesce(r.first_at, r.last_at), r.source_id, r.request_id`;
}

/** When a row's tokens were used; an unsplit total names only its first time, and none when it has none. */
const USED_AT_SQL = "coalesce(r.first_at, CASE WHEN r.total IS NOT 'unsplit' THEN r.last_at END)";

/**
 * One row per group and UTC day of these runs' (?1) and sessions' (?2) requests. The rule that sums requests gives the same usage for
 * these sums as for the requests: it adds the counts of a group's day and takes the earliest and the latest time. A request with no
 * token is summed apart, as the rule leaves its time out of the parts, and so is an unsplit total, whose time names no day. With
 * `isPlaced`, there is also one per place, the local day or hour of ?4 ms at the offset ?3, for those from ?5 up to, not at, ?6;
 * those of no known time or from before ?7 are in no place, and always given.
 */
const sumsSql = (isPlaced: boolean): string => `WITH asked AS (
    SELECT * FROM usage_groups WHERE run_id IN (SELECT value FROM json_each(?1))
    UNION ALL SELECT * FROM usage_groups WHERE session_id IN (SELECT value FROM json_each(?2))
  )
  SELECT coalesce(g.run_id, g.session_id) AS owner, ${SHARED_SQL}, min(r.first_at) AS first_at, max(r.last_at) AS last_at,
    sum(r.input_tokens) AS input, sum(r.output_tokens) AS output, sum(r.cache_read_tokens) AS cache_read, sum(r.cache_write_tokens) AS cache_write,
    sum(r.cache_write_5m_tokens) AS cache_write_5m, sum(r.cache_write_1h_tokens) AS cache_write_1h, r.total IS 'unsplit' AS is_unsplit,
    ${isPlaced ? `CASE WHEN ${USED_AT_SQL} >= ?7 THEN (${USED_AT_SQL} + ?3) / ?4 END` : "NULL"} AS place
  FROM asked g JOIN model_requests r ON r.group_id = g.id
  ${isPlaced ? `WHERE ${USED_AT_SQL} IS NULL OR ${USED_AT_SQL} < ?7 OR (${USED_AT_SQL} >= ?5 AND ${USED_AT_SQL} < ?6)` : ""}
  GROUP BY g.id, r.first_at / ${DAY_MS}, r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens = 0, is_unsplit${isPlaced ? ", place" : ""}`;
const SUMS_SQL = sumsSql(false);
const PLACED_SUMS_SQL = sumsSql(true);

/** The models whose tokens have a day, so that a price may apply, by who served them. */
const PRICED_MODELS_SQL = `SELECT DISTINCT g.provider, g.model FROM usage_groups g WHERE EXISTS (
    SELECT 1 FROM model_requests r WHERE r.group_id = g.id AND r.first_at IS NOT NULL AND r.total IS NOT 'unsplit'
      AND r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens > 0
  ) ORDER BY g.model`;

/** A request's key begins with its source, of which there are few, so each id is found by the key and needs no index of its own. */
const WITH_ID_SQL = `SELECT s.transcript, r.request_id, r.total, r.first_at, r.last_at, ${TOKENS_SQL}, ${SHARED_SQL}, g.run_id, g.session_id
  FROM request_sources s CROSS JOIN model_requests r ON r.source_id = s.id AND r.request_id = ? JOIN usage_groups g ON g.id = r.group_id ORDER BY r.source_id LIMIT 1`;

const OWNERS_SQL = `SELECT DISTINCT g.run_id, g.session_id FROM model_requests r JOIN usage_groups g ON g.id = r.group_id
  WHERE coalesce(r.first_at, r.last_at) < ? AND coalesce(r.last_at, r.first_at) >= ? ORDER BY g.run_id, g.session_id`;

/** The rows that may price what a provider served in the sums a reader was made for. */
type PriceReader = (provider: string | null) => readonly PriceRow[];

/**
 * What these sums come to at the prices held now, each day's at the price in force then; null for none. What names no day is priced
 * apart from the rest, so that it takes no price from the days that are known.
 */
function amountOfSums(sums: readonly SumRow[], pricesOf: PriceReader, cost = usageOf(sums.map(toSummed))): Amount | null {
  const [first] = sums;
  if (cost !== null && first !== undefined && sums.every(({ provider, is_unsplit }) => provider === first.provider && is_unsplit === first.is_unsplit)) {
    return amountOf(cost, pricesOf(first.provider), first.provider);
  }
  const served = Map.groupBy(sums, ({ provider, is_unsplit }) => JSON.stringify([provider, is_unsplit]));
  return amountOfAll([...served.values()].map((rows) => {
    const { provider } = rows[0]!;
    return { cost: usageOf(rows.map(toSummed)), provider, rows: pricesOf(provider) };
  }));
}

const isoOf = (at: number): string => new Date(at).toISOString();

function msOf(what: string, at: string | null): number | null {
  const ms = at === null ? null : Date.parse(at);
  if (ms !== null && Number.isNaN(ms)) throw new ValueError(`${what} must be a time, got ${JSON.stringify(at)}`);
  return ms;
}

/** The earlier, or the later, of two times, a missing one left out. */
function timeOf(pick: (...times: number[]) => number, a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : pick(a, b);
}

function rowOf({ model, request, last, agentId }: NewModelRequest, { host, provider, billing }: RequestConditions): RequestRow {
  const { "5m": fiveMinutes = null, "1h": oneHour = null, ...others } = request.cacheWrites ?? {};
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) throw new ValueError(`a cache write's lifetime must be 5m or 1h, got ${JSON.stringify(unknown)}`);
  return {
    host, model, provider, billing,
    tier: request.tier, region: request.region, prompt_over: request.promptOver, prompt_up_to: request.promptUpTo,
    first_at: msOf("a request's first time", request.firstUsedAt), last_at: msOf("a request's last time", last),
    input: request.inputTokens, output: request.outputTokens, cache_read: request.cacheReadTokens, cache_write: request.cacheWriteTokens,
    cache_write_5m: fiveMinutes, cache_write_1h: oneHour,
    agent_id: agentId ?? null,
  };
}

function toRequest(row: RequestRow): Omit<ModelRequest, "id"> {
  const cacheWrites = {
    ...(row.cache_write_5m === null ? {} : { "5m": row.cache_write_5m }),
    ...(row.cache_write_1h === null ? {} : { "1h": row.cache_write_1h }),
  };
  const request: RequestUsage = {
    firstUsedAt: row.first_at === null ? null : isoOf(row.first_at),
    tier: row.tier,
    region: row.region,
    promptOver: row.prompt_over,
    promptUpTo: row.prompt_up_to,
    inputTokens: row.input,
    outputTokens: row.output,
    cacheReadTokens: row.cache_read,
    cacheWriteTokens: row.cache_write,
    ...(Object.keys(cacheWrites).length === 0 ? {} : { cacheWrites }),
  };
  return { model: row.model, request, last: row.last_at === null ? null : isoOf(row.last_at) };
}

type HeldRequestRow = RequestRow & { transcript: string | null; request_id: string | Uint8Array; total: RequestTotal | null };
const toHeldRequest = (row: HeldRequestRow): HeldRequest => ({
  id: requestIdOf(row.request_id), transcript: row.transcript, total: row.total,
  host: row.host, provider: row.provider, billing: row.billing,
  ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
  ...toRequest(row),
});

/** The last use of each unsplit total of any token among these sums. */
const unsplitIn = (sums: readonly SumRow[]): PlacedMeasure["unsplit"] =>
  sums.flatMap((row) => (row.is_unsplit === 1 && row.last_at !== null && TOKEN_COLUMNS.some((column) => row[column] > 0) ? [{ model: row.model, lastAt: isoOf(row.last_at) }] : []));

type GroupKeyRow = Pick<SharedRow, "model" | "tier" | "region" | "prompt_over" | "prompt_up_to" | "agent_id">;
/** What tells an owner's group from its others, but for the provider and the billing. */
const groupKey = ({ model, tier, region, prompt_over, prompt_up_to, agent_id }: GroupKeyRow): string => `${model}\n${tier}\n${region}\n${prompt_over}\n${prompt_up_to}\n${agent_id}`;

const toSummed = (row: SumRow) => ({ ...toRequest(row), isUnsplit: row.is_unsplit === 1 });

const ownerOf = (row: { run_id: string | null; session_id: string | null }): UsageOwner =>
  row.run_id === null ? { of: "session", id: row.session_id! } : { of: "run", id: row.run_id };

/** The tokens of these rows per model, a model that used none left out, in an order and a form that two equal sums share. */
function tokensPerModel(rows: Iterable<TokenRow & { model: string }>): string {
  const sums = new Map<string, number[]>();
  for (const row of rows) {
    const sum = sums.get(row.model);
    sums.set(row.model, TOKEN_COLUMNS.map((column, i) => (sum?.[i] ?? 0) + row[column]));
  }
  return JSON.stringify([...sums].filter(([, counts]) => counts.some((count) => count !== 0)).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * A held request once it is read again, for `owner` or a copy of it for another. No count falls. A reading with no lower count is the
 * later one, so what its tokens were used under holds; the lifetimes stay one reading's, as those of two may add up to more than was written.
 */
function readAgain(held: RequestRow, reading: RequestRow, isOwners: boolean): RequestRow {
  const isLater = TOKEN_COLUMNS.every((column) => reading[column] >= held[column]);
  const { model, tier, region, prompt_over, prompt_up_to } = isLater ? reading : held;
  const lifetimes = isLater && (reading.cache_write_5m !== null || reading.cache_write_1h !== null) ? reading : held;
  return {
    host: held.host, model, tier, region, prompt_over, prompt_up_to,
    // The run's own reading of a request is surer than one that names an agent started inside it.
    agent_id: reading.agent_id === null ? null : held.agent_id,
    provider: (isOwners ? reading.provider : null) ?? held.provider,
    billing: (isOwners ? reading.billing : null) ?? held.billing,
    first_at: timeOf(Math.min, held.first_at, reading.first_at),
    last_at: timeOf(Math.max, held.last_at, reading.last_at),
    input: Math.max(held.input, reading.input),
    output: Math.max(held.output, reading.output),
    cache_read: Math.max(held.cache_read, reading.cache_read),
    cache_write: Math.max(held.cache_write, reading.cache_write),
    cache_write_5m: lifetimes.cache_write_5m,
    cache_write_1h: lifetimes.cache_write_1h,
  };
}

const ROW_KEYS = ["first_at", "last_at", ...TOKEN_COLUMNS, "cache_write_5m", "cache_write_1h", "model", "provider", "billing", "tier", "region", "prompt_over", "prompt_up_to", "agent_id"] as const;
/** Whether a request read again is as it was held, so nothing is written. */
const isSame = (held: RequestRow, after: RequestRow): boolean => ROW_KEYS.every((key) => held[key] === after[key]);

const valuesOf = (row: RequestRow): (number | null)[] => [row.first_at, row.last_at, row.input, row.output, row.cache_read, row.cache_write, row.cache_write_5m, row.cache_write_1h];

export class ModelRequestRepository {
  /** What owners used, by their id, as read since the record last changed, null for one with no request. */
  private held: { version: string; measures: Map<string, HeldMeasure | null> } | null = null;

  constructor(
    private readonly log: EventLog,
    private readonly prices: PriceRepository,
  ) {}

  /**
   * Records the requests of one reading that `owner` made. One not held is added. One held already, whoever read it, stays one row: its
   * counts and its last time grow to the reading's and never fall. It keeps its owner, but for the moves `takerFor` names. Not an event.
   * While the owner has a total, only what replaceTotal leaves of the reading is recorded, so none is counted twice. `isWhole` is false
   * for a reading that may hold only some of the owner's requests, which proves no total.
   */
  record(owner: UsageOwner, conditions: RequestConditions, reading: readonly NewModelRequest[], { isWhole = true }: { isWhole?: boolean } = {}): void {
    if (conditions.billing !== null) assertOneOf("a request's billing", BILLINGS, conditions.billing);
    if (reading.length === 0) return;
    this.log.write(() => {
      // A long session is read again at each prompt, so most of a reading is held already: what is as it was held is left at once.
      const tail = this.tailOf(owner, conditions, reading);
      const rows = (tail ?? reading).map((request) => ({ request, row: rowOf(request, conditions) }));
      const requests = tail === null ? this.replaceTotal(owner, rows, isWhole) : rows;
      addModels(this.log.db, [...new Set(requests.map(({ row }) => row.model))]);
      const held = this.heldBy(owner, requests.length);
      const [add, change] = [this.log.db.query(ADD_SQL), this.log.db.query(CHANGE_SQL)];
      const sources = new Map<string | null, number>();
      const groups = new Map<string, number>();
      const groupOf = (of: UsageOwner, row: RequestRow): number => {
        const key = JSON.stringify([of.id, row.host, row.model, row.provider, row.billing, row.tier, row.region, row.prompt_over, row.prompt_up_to, row.agent_id]);
        const known = groups.get(key) ?? this.groupId(of, row);
        groups.set(key, known);
        return known;
      };
      const takes = this.takerFor(owner);
      const left = new Set<number>();
      for (const { request, row } of requests) {
        const transcript = request.transcript ?? null;
        const source = sources.get(transcript) ?? this.sourceId(conditions.host, transcript);
        sources.set(transcript, source);
        const id = packedRequestId(request.id);
        const before = held(source, id);
        if (before !== null && (before.run_id ?? before.session_id) === owner.id && isSame(before, row)) continue;
        if (before === null) {
          add.run(groupOf(owner, row), ...valuesOf(row), source, id, request.isTotal === true ? "unnamed" : null);
          continue;
        }
        const holder = ownerOf(before);
        const isTaken = holder.id !== owner.id && takes(before, row, request.mayBeCopy === true);
        const keeper = isTaken ? owner : holder;
        const after = { ...readAgain(before, row, keeper.id === owner.id), ...(isTaken ? { agent_id: row.agent_id } : holder.id === owner.id ? {} : { agent_id: before.agent_id }) };
        if (keeper.id === holder.id && isSame(before, after)) continue;
        const group = groupOf(keeper, after);
        change.run(group, ...valuesOf(after), source, id);
        if (group !== before.group_id) left.add(before.group_id);
      }
      this.dropEmptyGroups(left);
    });
  }

  /**
   * The last requests of a long reading, when the owner holds all those before them already; null when it may not, when it has a total,
   * and for a short reading. A host's log only grows, so what an earlier reading of it gave is as it was, but for its last requests.
   * The earlier ones are held when, per group, they are as many as the owner holds beyond the last ones, of which it then holds many.
   * A run's own reading is compared with its own agent's requests alone. One of agents started inside it joins several logs, whose
   * last requests are not all at its end, so it is never cut.
   */
  private tailOf(owner: UsageOwner, { host, provider, billing }: RequestConditions, reading: readonly NewModelRequest[]): readonly NewModelRequest[] | null {
    if (reading.length <= ASKED_ONE_BY_ONE || reading.some(({ agentId }) => agentId !== undefined)) return null;
    const groups = this.log.db.query(COUNTS_SQL[owner.of]).all(owner.id) as (SharedRow & { n: number })[];
    // A condition the reading does not know stays as it is held; one it knows otherwise is to be written.
    if (groups.some((group) => (provider !== null && group.provider !== provider) || (billing !== null && group.billing !== billing))) return null;
    if (this.totalsOf(owner).length > 0) return null;
    const rest = new Map<string, number>();
    const add = (row: GroupKeyRow, n: number) => {
      const key = groupKey(row);
      rest.set(key, (rest.get(key) ?? 0) + n);
    };
    for (const group of groups) add(group, group.n);
    const tail = reading.slice(-TAIL);
    const held = this.log.db.query(HELD_SQL);
    let heldOfTail = 0;
    for (const { id, transcript } of tail) {
      const row = held.get(this.sourceId(host, transcript ?? null), packedRequestId(id)) as HeldRow | null;
      if (row === null || ownerOf(row).id !== owner.id) continue;
      heldOfTail += 1;
      add(row, -1);
    }
    if (heldOfTail < HELD_OF_TAIL) return null;
    for (const { model, request } of reading.slice(0, -TAIL)) {
      add({ model, tier: request.tier, region: request.region, prompt_over: request.promptOver, prompt_up_to: request.promptUpTo, agent_id: null }, -1);
    }
    return [...rest.values()].every((n) => n === 0) ? tail : null;
  }

  /**
   * Finds a request the record holds, whoever's it is. The owner's own come from one query at the start, as asking for each of a long
   * session's takes longer than all the rest: one that was written since, or is another's, is asked for. So is each of a short
   * reading, whose `size` is at most ASKED_ONE_BY_ONE, as its owner may hold many more.
   */
  private heldBy(owner: UsageOwner, size: number): (source: number, id: string | Uint8Array) => HeldRow | null {
    const held = this.log.db.query(HELD_SQL);
    if (size <= ASKED_ONE_BY_ONE) return (source, id) => held.get(source, id) as HeldRow | null;
    const keyOf = (source: number, id: string | Uint8Array) => (typeof id === "string" ? `${source} text ${id}` : `${source} ${Buffer.from(id.buffer, id.byteOffset, id.byteLength).toString("latin1")}`);
    const rows = this.log.db.query(HELD_OF_SQL[owner.of]).all(owner.id) as (HeldRow & { source_id: number; request_id: string | Uint8Array })[];
    const own = new Map(rows.map((row) => [keyOf(row.source_id, row.request_id), row]));
    return (source, id) => {
      const key = keyOf(source, id);
      const row = own.get(key);
      if (row === undefined) return held.get(source, id) as HeldRow | null;
      // Read twice in one reading, it is asked for, as the first may have changed it.
      own.delete(key);
      return row;
    };
  }

  /**
   * Whether `owner` takes a request that another owner holds. A run takes any a session holds, but one that may be a copy only
   * from the session that claimed the run. Of another run's it takes only one that run holds for an agent started inside it: its own
   * agent's, or, for an agent started inside both, when it is the nearer one. So a copy in another transcript moves nothing, and a resumed
   * agent's earlier run keeps what it holds.
   */
  private takerFor(owner: UsageOwner): (held: HeldRow, reading: RequestRow, mayBeCopy: boolean) => boolean {
    if (owner.of === "session") return () => false;
    let agents: Set<string> | undefined;
    const isOwnAgent = (id: string) => (agents ??= agentIdsOf(this.log, owner.id)).has(id);
    const claimed = new Map<string, boolean>();
    const nearer = new Map<string, boolean>();
    return (held, reading, mayBeCopy) => {
      if (held.run_id === null) {
        if (!mayBeCopy) return true;
        const session = held.session_id!;
        const isClaimed = claimed.get(session) ?? isOwnAgent((this.log.db.query("SELECT host_session_id AS id FROM sessions WHERE id = ?").get(session) as { id: string }).id);
        claimed.set(session, isClaimed);
        return isClaimed;
      }
      if (held.agent_id === null) return false;
      if (reading.agent_id === null) return isOwnAgent(held.agent_id);
      const isNearer = nearer.get(held.run_id) ?? isInside(this.log, owner.id, held.run_id);
      nearer.set(held.run_id, isNearer);
      return isNearer;
    };
  }

  /**
   * Holds `cost`, all the owner used up to now, as totals, for a reading that gives no requests. They take the place of the totals held
   * before, and leave out what the owner's own requests hold already. `until` is the last time of a usage that names none.
   */
  recordTotal(owner: UsageOwner, conditions: RequestConditions, cost: readonly ModelUsage[], until: string): void {
    if (conditions.billing !== null) assertOneOf("a request's billing", BILLINGS, conditions.billing);
    this.log.write(() => {
      this.dropTotals(this.totalsOf(owner));
      const held = new Map((this.ownUsageOf(owner) ?? []).map((usage) => [usage.model, usage]));
      addModels(this.log.db, [...new Set(cost.map(({ model }) => model))]);
      const source = this.sourceId(conditions.host, null);
      const add = this.log.db.query(ADD_SQL);
      let place = 0;
      for (const { model, firstUsedAt, lastUsedAt, parts, ...counts } of cost) {
        const known = held.get(model);
        const rest = Object.fromEntries(COUNT_KEYS.map((key) => [key, Math.max(0, counts[key] - (known?.[key] ?? 0))])) as Record<(typeof COUNT_KEYS)[number], number>;
        if (known !== undefined && COUNT_KEYS.every((key) => rest[key] === 0)) continue;
        const isSplit = parts !== undefined && known === undefined;
        for (const request of isSplit ? parts : [{ firstUsedAt: firstUsedAt ?? null, tier: null, region: null, promptOver: null, promptUpTo: null, ...rest }]) {
          const id = `total:${owner.id}:${place}:${model}`;
          const row = rowOf({ id, model, request, last: lastUsedAt ?? until }, conditions);
          add.run(this.groupId(owner, row), ...valuesOf(row), source, id, isSplit ? "split" : "unsplit");
          place += 1;
        }
      }
    });
  }

  /** Has all the owner's requests served by `provider` and made by `model`, each when given, and those of an unknown billing billed as `billing`. */
  setConditions(owner: UsageOwner, { provider, billing, model }: { provider?: string; billing?: Billing; model?: string }): void {
    if (billing !== undefined) assertOneOf("a request's billing", BILLINGS, billing);
    this.log.write(() => {
      if (model !== undefined) addModels(this.log.db, [model]);
      const groups = this.log.db.query(`SELECT g.id, ${SHARED_SQL} FROM usage_groups g WHERE g.${OWNER_COLUMNS[owner.of]} = ?`).all(owner.id) as (SharedRow & { id: number })[];
      const move = this.log.db.query("UPDATE model_requests SET group_id = ? WHERE group_id = ?");
      const left = new Set<number>();
      for (const group of groups) {
        const to = this.groupId(owner, { ...group, provider: provider ?? group.provider, billing: group.billing ?? billing ?? null, model: model ?? group.model });
        if (to === group.id) continue;
        move.run(to, group.id);
        left.add(group.id);
      }
      this.dropEmptyGroups(left);
    });
  }

  private totalsOf(owner: UsageOwner): TotalRow[] {
    return this.log.db.query(TOTALS_OF_SQL[owner.of]).all(owner.id) as TotalRow[];
  }

  private dropTotals(totals: readonly TotalRow[]): void {
    const drop = this.log.db.query(DROP_TOTAL_SQL);
    for (const { source_id, request_id } of totals) drop.run(source_id, request_id);
    this.dropEmptyGroups(new Set(totals.map(({ group_id }) => group_id)));
  }

  /**
   * The requests of the owner's reading to record beside, or in place of, the total held for it; all of them when it has none. The
   * reading proves the total when its requests up to the total's last time add up to it, per model and in all four counts: the total
   * then goes, in the caller's transaction. Else it stays, and only requests that began after its last time are given, as it may count
   * any other: also one that was under way then. Those of agents started inside a run were never in its total, so all of them are given.
   */
  private replaceTotal(owner: UsageOwner, reading: readonly ReadRow[], isWhole: boolean): readonly ReadRow[] {
    const totals = this.totalsOf(owner);
    if (totals.length === 0) return reading;
    const through = Math.max(...totals.map(({ last_at }) => last_at ?? Infinity));
    const counted = new Map<string, RequestRow>();
    const beside: ReadRow[] = [];
    for (const read of reading) {
      const { request, row } = read;
      if (row.agent_id !== null || (row.first_at ?? row.last_at ?? -Infinity) > through) beside.push(read);
      if (row.agent_id !== null || (row.last_at ?? row.first_at ?? -Infinity) > through) continue;
      const key = `${request.transcript ?? ""}\n${request.id}`;
      const before = counted.get(key);
      counted.set(key, before === undefined ? row : readAgain(before, row, true));
    }
    if (!isWhole || counted.size === 0 || tokensPerModel(counted.values()) !== tokensPerModel(totals)) return beside;
    this.dropTotals(totals);
    return reading;
  }

  private dropEmptyGroups(groups: ReadonlySet<number>): void {
    const drop = this.log.db.query(DROP_EMPTY_GROUP_SQL);
    for (const group of groups) drop.run(group);
  }

  /** The sessions with no tmb work whose usage the upgrade to version 81 did not carry over, and their tokens; their totals stay in the events. */
  leftOut(): { sessions: number; tokens: number } {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(USAGE_LEFT_OUT_KEY) as { value: string } | null;
    return row === null ? { sessions: 0, tokens: 0 } : (JSON.parse(row.value) as { sessions: number; tokens: number });
  }

  /** Whether the record holds any request of the owner, which usageOf tells too, in a time that grows with their number. */
  hasRequests(owner: UsageOwner): boolean {
    return this.log.db.query(HAS_REQUESTS_SQL[owner.of]).get(owner.id) !== null;
  }

  /** The tokens per model of the owner's requests, those of the agents started inside a run included; null when it has none. */
  usageOf(owner: UsageOwner): ModelUsage[] | null {
    return this.usagesOf([owner]).get(owner.id) ?? null;
  }

  /** The tokens per model of the requests the owner's own agent made; null when it has none. */
  ownUsageOf(owner: UsageOwner): ModelUsage[] | null {
    return usageOf((this.sumsOf([owner]).get(owner.id) ?? []).filter((row) => row.agent_id === null).map(toSummed));
  }

  /** The tokens per model of each owner's requests, by the owner's id; one with no request is left out. */
  usagesOf(owners: readonly UsageOwner[]): Map<string, ModelUsage[]> {
    return new Map([...this.measured(owners, false)].map(([id, { cost }]) => [id, cost]));
  }

  /** What the owner's requests come to at the prices held now, each day's at the price in force then; null when it has none. */
  amountOf(owner: UsageOwner): Amount | null {
    return this.amountsOf([owner]).get(owner.id) ?? null;
  }

  /** What each owner's requests come to at the prices held now, by the owner's id; one with no request is left out. Throws when the prices cannot be read. */
  amountsOf(owners: readonly UsageOwner[]): Map<string, Amount> {
    const held = this.sumsOf(owners);
    const pricesOf = this.priceReader(held);
    return new Map([...held].map(([id, sums]) => [id, amountOfSums(sums, pricesOf)!]));
  }

  /** The usage and the amount of each owner, by its id; one with no request is left out. */
  measuresOf(owners: readonly UsageOwner[]): Map<string, Measure> {
    return this.measured(owners, true) as Map<string, Measure>;
  }

  /** From now on, keeps what measuresOf and usagesOf read until the record changes, for a reader that asks for the same owners again and changes no answer it gets. */
  holdMeasures(): void {
    this.held ??= { version: "", measures: new Map() };
  }

  private measured(owners: readonly UsageOwner[], isPriced: boolean): Map<string, HeldMeasure> {
    const held = this.heldNow();
    if (held === null) return this.readMeasures(owners, isPriced);
    const asked = [...new Map(owners.map((owner) => [owner.id, owner])).values()].filter(({ id }) => {
      const measure = held.get(id);
      return measure === undefined || (isPriced && measure !== null && measure.amount === undefined);
    });
    const read = this.readMeasures(asked, isPriced);
    for (const { id } of asked) held.set(id, read.get(id) ?? null);
    return new Map(owners.flatMap(({ id }) => {
      const measure = held.get(id);
      return measure ? [[id, measure] as const] : [];
    }));
  }

  /** What is held of the record as it is now. Null when nothing is to be held, as inside a transaction, whose changes may be undone. */
  private heldNow(): Map<string, HeldMeasure | null> | null {
    if (this.held === null || this.log.db.inTransaction) return null;
    // The first number grows with every other connection's commit, the second with this one's own changes.
    const { version } = this.log.db.query("SELECT data_version || ':' || total_changes() AS version FROM pragma_data_version").get() as { version: string };
    if (version !== this.held.version) this.held = { version, measures: new Map() };
    return this.held.measures;
  }

  private readMeasures(owners: readonly UsageOwner[], isPriced: boolean): Map<string, HeldMeasure> {
    const held = this.sumsOf(owners);
    const amountOf = isPriced ? this.amountReader(held) : null;
    return new Map([...held].map(([id, sums]) => {
      const cost = usageOf(sums.map(toSummed))!;
      return [id, amountOf === null ? { cost } : { cost, amount: amountOf(sums, cost) }];
    }));
  }

  /** The usage and the amount of each owner in each local day or hour it used tokens in, the first first; one that used none in the span is left out. */
  placedMeasuresOf(owners: readonly UsageOwner[], { unit, tzOffset, from, to, recordStart }: Places): Map<string, PlacedMeasure[]> {
    const [offset, length] = [tzOffset * MINUTE_MS, unit === "hour" ? 60 * MINUTE_MS : DAY_MS];
    const sums = this.sumsOf(owners, [offset, length, msOf("the start of a time range", from)!, msOf("the end of a time range", to)!, msOf("the record's start", recordStart)!]);
    const amountOf = this.amountReader(sums);
    return new Map([...sums].map(([id, rows]) => [
      id,
      [...Map.groupBy(rows, ({ place }) => place)]
        .sort(([a], [b]) => (a ?? -Infinity) - (b ?? -Infinity))
        .map(([place, here]) => {
          const cost = usageOf(here.map(toSummed))!;
          return { at: place === null ? null : isoOf(place * length - offset), cost, amount: amountOf(here, cost), unsplit: unsplitIn(here) };
        }),
    ]));
  }

  /** When each of these sessions last made a request the record holds; one with none is left out. */
  lastUsedAt(sessions: readonly string[]): Map<string, string> {
    const rows = this.log.db.query("SELECT g.session_id AS id, max(r.last_at) AS at FROM usage_groups g JOIN model_requests r ON r.group_id = g.id WHERE g.session_id IN (SELECT value FROM json_each(?)) GROUP BY g.session_id").all(JSON.stringify(sessions)) as { id: string; at: number | null }[];
    return new Map(rows.flatMap(({ id, at }) => (at === null ? [] : [[id, isoOf(at)] as const])));
  }

  /** The exact ids of the models each provider served, null for one not named, whose tokens have a day: only those can be priced. */
  modelsByProvider(): UsedModels[] {
    const rows = this.log.db.query(PRICED_MODELS_SQL).all() as { provider: string | null; model: string }[];
    return [...Map.groupBy(rows, ({ provider }) => provider)].map(([provider, held]) => ({ provider, models: held.map(({ model }) => model) }));
  }

  /** Reads the prices of all the models a provider served in these sums at once, so that many owners take no more reads than one. */
  private priceReader(held: ReadonlyMap<string, readonly SumRow[]>): PriceReader {
    const read = new Map<string | null, readonly PriceRow[]>();
    let models: Map<string | null, Set<string>> | undefined;
    return (provider) => {
      if (models === undefined) {
        models = new Map();
        for (const row of [...held.values()].flat()) models.set(row.provider, (models.get(row.provider) ?? new Set()).add(row.model));
      }
      const rows = read.get(provider) ?? this.prices.pricesOf([...(models.get(provider) ?? [])].sort(), provider);
      read.set(provider, rows);
      return rows;
    };
  }

  /** Prices sums; null when the prices cannot be read, as a missing amount must never fail a stop, a prompt or a page. */
  private amountReader(held: ReadonlyMap<string, readonly SumRow[]>): (sums: readonly SumRow[], cost: ModelUsage[]) => Amount | null {
    const pricesOf = this.priceReader(held);
    return (sums, cost) => {
      try {
        return amountOfSums(sums, pricesOf, cost);
      } catch {
        return null;
      }
    };
  }

  /** The owner's requests by the time they began, each with where it came from. */
  requestsOf(owner: UsageOwner): HeldRequest[] {
    return (this.log.db.query(REQUESTS_OF_SQL[owner.of]).all(owner.id) as HeldRequestRow[]).map(toHeldRequest);
  }

  /** Those of `ids` that are held, by id, each with who made it. The ids must be unique across hosts, as a provider's own are. */
  withIds(ids: readonly string[]): Map<string, { owner: UsageOwner; request: HeldRequest }> {
    const find = this.log.db.query(WITH_ID_SQL);
    return new Map([...new Set(ids)].flatMap((id) => {
      const row = find.get(packedRequestId(id)) as (HeldRequestRow & { run_id: string | null; session_id: string | null }) | null;
      return row === null ? [] : [[id, { owner: ownerOf(row), request: toHeldRequest(row) }] as const];
    }));
  }

  /** The runs and sessions with a request under way at some time from `from` up to, not at, `to`. It reads every request, as an index by time would add a third to each row's size. */
  ownersBetween(from: string, to: string): UsageOwner[] {
    const rows = this.log.db.query(OWNERS_SQL).all(msOf("the end of a time range", to), msOf("the start of a time range", from)) as { run_id: string | null; session_id: string | null }[];
    return rows.map(ownerOf);
  }

  private sumsOf(owners: readonly UsageOwner[], places?: [offset: number, length: number, from: number, to: number, recordStart: number]): Map<string, SumRow[]> {
    if (owners.length === 0) return new Map();
    const idsOf = (kind: UsageOwner["of"]) => JSON.stringify(owners.flatMap(({ of, id }) => (of === kind ? [id] : [])));
    const ids = [idsOf("run"), idsOf("session")] as const;
    const rows = (places === undefined ? this.log.db.query(SUMS_SQL).all(...ids) : this.log.db.query(PLACED_SUMS_SQL).all(...ids, ...places)) as SumRow[];
    return Map.groupBy(rows, ({ owner }) => owner);
  }

  /** The number of the ids that are unique in this transcript, or at the whole host for null. */
  private sourceId(host: string, transcript: string | null): number {
    const held = this.log.db.query("SELECT id FROM request_sources WHERE host = ? AND coalesce(transcript, '') = coalesce(?, '')").get(host, transcript) as { id: number } | null;
    return held?.id ?? Number(this.log.db.query("INSERT INTO request_sources (host, transcript) VALUES (?, ?)").run(host, transcript).lastInsertRowid);
  }

  /** The number of the owner's group with these conditions, a missing one equal to a missing one. */
  private groupId(owner: UsageOwner, { host, model, provider, billing, tier, region, prompt_over, prompt_up_to, agent_id }: SharedRow): number {
    const values = [owner.id, host, model, provider, billing, tier, region, prompt_over, prompt_up_to, agent_id];
    const column = OWNER_COLUMNS[owner.of];
    const held = this.log.db
      .query(
        `SELECT id FROM usage_groups WHERE ${column} = ? AND host = ? AND model = ? AND coalesce(provider, '') = coalesce(?, '') AND coalesce(billing, '') = coalesce(?, '')
         AND coalesce(tier, '') = coalesce(?, '') AND coalesce(region, '') = coalesce(?, '') AND coalesce(prompt_over, -1) = coalesce(?, -1) AND coalesce(prompt_up_to, -1) = coalesce(?, -1) AND coalesce(agent_id, '') = coalesce(?, '')`,
      )
      .get(...values) as { id: number } | null;
    if (held !== null) return held.id;
    const add = this.log.db.query(`INSERT INTO usage_groups (${column}, host, model, provider, billing, tier, region, prompt_over, prompt_up_to, agent_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return Number(add.run(...values).lastInsertRowid);
  }
}
