// The requests models answered, each held once under its host's id, and the usage and amounts they add up to. Like `prices` they are not
// folded from events: writing one makes no event and a rebuild leaves them alone (upgrade-model-requests.ts says why).
import { DAY_MS } from "../platform/index.ts";
import { type Amount, amountOfAll, type PriceRow } from "./amounts.ts";
import type { EventLog } from "./event-log.ts";
import { addModels } from "./models.ts";
import type { PriceRepository } from "./prices.ts";
import { packedRequestId, requestIdOf } from "./request-ids.ts";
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
 */
export type NewModelRequest = ModelRequest & { transcript?: string | null; isTotal?: boolean };
/**
 * What a row that is no single request sums. The upgrade to version 80 carried over `split`, the requests of one part, and `unsplit`, all of
 * a model's, whose days and conditions nobody knows; a reading gives `unnamed`, the tokens its host counts beyond the requests it names.
 */
export type RequestTotal = "split" | "unsplit" | "unnamed";
/** A request as the record holds it, or, with `total` set, the sum of some. */
export type HeldRequest = ModelRequest & RequestConditions & { transcript: string | null; total: RequestTotal | null };

type TokenRow = { input: number; output: number; cache_read: number; cache_write: number; cache_write_5m: number | null; cache_write_1h: number | null };
type TimeRow = { first_at: number | null; last_at: number | null };
type SharedRow = { host: string; model: string; provider: string | null; billing: Billing | null; tier: string | null; region: string | null; prompt_over: number | null; prompt_up_to: number | null };
type RequestRow = TokenRow & TimeRow & SharedRow;
type SumRow = RequestRow & { owner: string; is_unsplit: number };
type HeldRow = RequestRow & { group_id: number; run_id: string | null; session_id: string | null };

const OWNER_COLUMNS = { run: "run_id", session: "session_id" } as const;
const TOKEN_COLUMNS = ["input", "output", "cache_read", "cache_write"] as const;

const SHARED_SQL = "g.host, g.model, g.provider, g.billing, g.tier, g.region, g.prompt_over, g.prompt_up_to";
const TOKENS_SQL = `r.input_tokens AS input, r.output_tokens AS output, r.cache_read_tokens AS cache_read, r.cache_write_tokens AS cache_write,
  r.cache_write_5m_tokens AS cache_write_5m, r.cache_write_1h_tokens AS cache_write_1h`;

const HELD_SQL = `SELECT r.group_id, r.first_at, r.last_at, ${TOKENS_SQL}, g.run_id, g.session_id, ${SHARED_SQL}
  FROM model_requests r JOIN usage_groups g ON g.id = r.group_id WHERE r.source_id = ? AND r.request_id = ?`;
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

function totalsSql(column: string): string {
  return `SELECT r.source_id, r.request_id, r.group_id, r.last_at, g.model, ${TOKENS_SQL}
    FROM usage_groups g JOIN model_requests r ON r.group_id = g.id WHERE g.${column} = ? AND r.total IN ('split', 'unsplit')`;
}

function requestsSql(column: string): string {
  return `SELECT s.transcript, r.request_id, r.total, r.first_at, r.last_at, ${TOKENS_SQL}, ${SHARED_SQL}
    FROM usage_groups g JOIN model_requests r ON r.group_id = g.id JOIN request_sources s ON s.id = r.source_id
    WHERE g.${column} = ? ORDER BY coalesce(r.first_at, r.last_at), r.source_id, r.request_id`;
}

/**
 * One row per group and UTC day of these runs' (?1) and sessions' (?2) requests. The rule that sums requests gives the same usage for
 * these sums as for the requests: it adds the counts of a group's day and takes the earliest and the latest time. A request with no
 * token is summed apart, as the rule leaves its time out of the parts, and so is an unsplit total, whose time names no day.
 */
const SUMS_SQL = `WITH asked AS (
    SELECT * FROM usage_groups WHERE run_id IN (SELECT value FROM json_each(?1))
    UNION ALL SELECT * FROM usage_groups WHERE session_id IN (SELECT value FROM json_each(?2))
  )
  SELECT coalesce(g.run_id, g.session_id) AS owner, ${SHARED_SQL}, min(r.first_at) AS first_at, max(r.last_at) AS last_at,
    sum(r.input_tokens) AS input, sum(r.output_tokens) AS output, sum(r.cache_read_tokens) AS cache_read, sum(r.cache_write_tokens) AS cache_write,
    sum(r.cache_write_5m_tokens) AS cache_write_5m, sum(r.cache_write_1h_tokens) AS cache_write_1h, r.total IS 'unsplit' AS is_unsplit
  FROM asked g JOIN model_requests r ON r.group_id = g.id
  GROUP BY g.id, r.first_at / ${DAY_MS}, r.input_tokens + r.output_tokens + r.cache_read_tokens + r.cache_write_tokens = 0, is_unsplit`;

const OWNERS_SQL = `SELECT DISTINCT g.run_id, g.session_id FROM model_requests r JOIN usage_groups g ON g.id = r.group_id
  WHERE coalesce(r.first_at, r.last_at) < ? AND coalesce(r.last_at, r.first_at) >= ? ORDER BY g.run_id, g.session_id`;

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

function rowOf({ model, request, last }: NewModelRequest, { host, provider, billing }: RequestConditions): RequestRow {
  const { "5m": fiveMinutes = null, "1h": oneHour = null, ...others } = request.cacheWrites ?? {};
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) throw new ValueError(`a cache write's lifetime must be 5m or 1h, got ${JSON.stringify(unknown)}`);
  return {
    host, model, provider, billing,
    tier: request.tier, region: request.region, prompt_over: request.promptOver, prompt_up_to: request.promptUpTo,
    first_at: msOf("a request's first time", request.firstUsedAt), last_at: msOf("a request's last time", last),
    input: request.inputTokens, output: request.outputTokens, cache_read: request.cacheReadTokens, cache_write: request.cacheWriteTokens,
    cache_write_5m: fiveMinutes, cache_write_1h: oneHour,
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

const valuesOf = (row: RequestRow): (number | null)[] => [row.first_at, row.last_at, row.input, row.output, row.cache_read, row.cache_write, row.cache_write_5m, row.cache_write_1h];

export class ModelRequestRepository {
  constructor(
    private readonly log: EventLog,
    private readonly prices: PriceRepository,
  ) {}

  /**
   * Records the requests of one reading that `owner` made. One not held is added. One held already, whoever read it, stays one row: its
   * counts and its last time grow to the reading's and never fall. It keeps its owner, but that a run takes it from a session. Not an event.
   * While the owner has a carried total, only what replaceTotal leaves of the reading is recorded, so none is counted twice.
   */
  record(owner: UsageOwner, conditions: RequestConditions, reading: readonly NewModelRequest[]): void {
    if (conditions.billing !== null) assertOneOf("a request's billing", BILLINGS, conditions.billing);
    this.log.write(() => {
      const requests = this.replaceTotal(owner, conditions, reading);
      addModels(this.log.db, [...new Set(requests.map(({ model }) => model))]);
      const [held, add, change] = [this.log.db.query(HELD_SQL), this.log.db.query(ADD_SQL), this.log.db.query(CHANGE_SQL)];
      const sources = new Map<string | null, number>();
      const groups = new Map<string, number>();
      const groupOf = (of: UsageOwner, row: RequestRow): number => {
        const key = JSON.stringify([of.id, row.host, row.model, row.provider, row.billing, row.tier, row.region, row.prompt_over, row.prompt_up_to]);
        const known = groups.get(key) ?? this.groupId(of, row);
        groups.set(key, known);
        return known;
      };
      const left = new Set<number>();
      for (const request of requests) {
        const transcript = request.transcript ?? null;
        const source = sources.get(transcript) ?? this.sourceId(conditions.host, transcript);
        sources.set(transcript, source);
        const id = packedRequestId(request.id);
        const reading = rowOf(request, conditions);
        const before = held.get(source, id) as HeldRow | null;
        if (before === null) {
          add.run(groupOf(owner, reading), ...valuesOf(reading), source, id, request.isTotal === true ? "unnamed" : null);
          continue;
        }
        const keeper = before.run_id === null && owner.of === "run" ? owner : ownerOf(before);
        const after = readAgain(before, reading, keeper.id === owner.id);
        const group = groupOf(keeper, after);
        if (group === before.group_id && JSON.stringify(valuesOf(after)) === JSON.stringify(valuesOf(before))) continue;
        change.run(group, ...valuesOf(after), source, id);
        if (group !== before.group_id) left.add(before.group_id);
      }
      this.dropEmptyGroups(left);
    });
  }

  /**
   * The requests of the owner's reading to record beside, or in place of, the total carried for it; all of them when it has none. The
   * reading proves the total when its requests up to the total's last time add up to it, per model and in all four counts: the total
   * then goes, in the caller's transaction. Else it stays, and only requests that began after its last time are given, as it may count
   * any other: also one that was under way then.
   */
  private replaceTotal(owner: UsageOwner, conditions: RequestConditions, reading: readonly NewModelRequest[]): readonly NewModelRequest[] {
    const totals = this.log.db.query(TOTALS_OF_SQL[owner.of]).all(owner.id) as (TokenRow & { source_id: number; request_id: string; group_id: number; last_at: number | null; model: string })[];
    if (totals.length === 0) return reading;
    const through = Math.max(...totals.map(({ last_at }) => last_at ?? Infinity));
    const counted = new Map<string, RequestRow>();
    const later: NewModelRequest[] = [];
    for (const request of reading) {
      const row = rowOf(request, conditions);
      if ((row.first_at ?? row.last_at ?? -Infinity) > through) later.push(request);
      if ((row.last_at ?? row.first_at ?? -Infinity) > through) continue;
      const key = JSON.stringify([request.transcript ?? null, request.id]);
      const before = counted.get(key);
      counted.set(key, before === undefined ? row : readAgain(before, row, true));
    }
    if (counted.size === 0 || tokensPerModel(counted.values()) !== tokensPerModel(totals)) return later;
    const drop = this.log.db.query(DROP_TOTAL_SQL);
    for (const { source_id, request_id } of totals) drop.run(source_id, request_id);
    this.dropEmptyGroups(new Set(totals.map(({ group_id }) => group_id)));
    return reading;
  }

  private dropEmptyGroups(groups: ReadonlySet<number>): void {
    const drop = this.log.db.query(DROP_EMPTY_GROUP_SQL);
    for (const group of groups) drop.run(group);
  }

  /** The sessions with no tmb work whose usage the upgrade to version 80 did not carry over, and their tokens; their totals stay in the events. */
  leftOut(): { sessions: number; tokens: number } {
    const row = this.log.db.query("SELECT value FROM meta WHERE key = ?").get(USAGE_LEFT_OUT_KEY) as { value: string } | null;
    return row === null ? { sessions: 0, tokens: 0 } : (JSON.parse(row.value) as { sessions: number; tokens: number });
  }

  /** The tokens per model of the owner's requests, in the shape a run's cost has; null when it has none. */
  usageOf(owner: UsageOwner): ModelUsage[] | null {
    return this.usagesOf([owner]).get(owner.id) ?? null;
  }

  /** The tokens per model of each owner's requests, by the owner's id; one with no request is left out. */
  usagesOf(owners: readonly UsageOwner[]): Map<string, ModelUsage[]> {
    return new Map([...this.sumsOf(owners)].map(([id, sums]) => [id, usageOf(sums.map(toSummed))!]));
  }

  /** What the owner's requests come to at the prices held now, each day's at the price in force then; null when it has none. */
  amountOf(owner: UsageOwner): Amount | null {
    return this.amountsOf([owner]).get(owner.id) ?? null;
  }

  /** What each owner's requests come to at the prices held now, by the owner's id; one with no request is left out. */
  amountsOf(owners: readonly UsageOwner[]): Map<string, Amount> {
    const read = new Map<string, PriceRow[]>();
    const pricesOf = (models: readonly string[], provider: string | null): PriceRow[] => {
      const key = JSON.stringify([provider, models]);
      const rows = read.get(key) ?? this.prices.pricesOf(models, provider);
      read.set(key, rows);
      return rows;
    };
    return new Map([...this.sumsOf(owners)].map(([id, sums]) => {
      const costs = [...Map.groupBy(sums, ({ provider }) => provider)].map(([provider, served]) => {
        const cost = usageOf(served.map(toSummed))!;
        return { cost, provider, rows: pricesOf(cost.map(({ model }) => model), provider) };
      });
      return [id, amountOfAll(costs)!];
    }));
  }

  /** The owner's requests by the time they began, each with where it came from. */
  requestsOf(owner: UsageOwner): HeldRequest[] {
    type Row = RequestRow & { transcript: string | null; request_id: string | Uint8Array; total: RequestTotal | null };
    return (this.log.db.query(REQUESTS_OF_SQL[owner.of]).all(owner.id) as Row[]).map((row) => ({
      id: requestIdOf(row.request_id), transcript: row.transcript, total: row.total,
      host: row.host, provider: row.provider, billing: row.billing,
      ...toRequest(row),
    }));
  }

  /** The runs and sessions with a request under way at some time from `from` up to, not at, `to`. It reads every request, as an index by time would add a third to each row's size. */
  ownersBetween(from: string, to: string): UsageOwner[] {
    const rows = this.log.db.query(OWNERS_SQL).all(msOf("the end of a time range", to), msOf("the start of a time range", from)) as { run_id: string | null; session_id: string | null }[];
    return rows.map(ownerOf);
  }

  private sumsOf(owners: readonly UsageOwner[]): Map<string, SumRow[]> {
    const idsOf = (kind: UsageOwner["of"]) => JSON.stringify(owners.flatMap(({ of, id }) => (of === kind ? [id] : [])));
    const rows = this.log.db.query(SUMS_SQL).all(idsOf("run"), idsOf("session")) as SumRow[];
    return Map.groupBy(rows, ({ owner }) => owner);
  }

  /** The number of the ids that are unique in this transcript, or at the whole host for null. */
  private sourceId(host: string, transcript: string | null): number {
    const held = this.log.db.query("SELECT id FROM request_sources WHERE host = ? AND coalesce(transcript, '') = coalesce(?, '')").get(host, transcript) as { id: number } | null;
    return held?.id ?? Number(this.log.db.query("INSERT INTO request_sources (host, transcript) VALUES (?, ?)").run(host, transcript).lastInsertRowid);
  }

  /** The number of the owner's group with these conditions, a missing one equal to a missing one. */
  private groupId(owner: UsageOwner, { host, model, provider, billing, tier, region, prompt_over, prompt_up_to }: SharedRow): number {
    const values = [owner.id, host, model, provider, billing, tier, region, prompt_over, prompt_up_to];
    const column = OWNER_COLUMNS[owner.of];
    const held = this.log.db
      .query(
        `SELECT id FROM usage_groups WHERE ${column} = ? AND host = ? AND model = ? AND coalesce(provider, '') = coalesce(?, '') AND coalesce(billing, '') = coalesce(?, '')
         AND coalesce(tier, '') = coalesce(?, '') AND coalesce(region, '') = coalesce(?, '') AND coalesce(prompt_over, -1) = coalesce(?, -1) AND coalesce(prompt_up_to, -1) = coalesce(?, -1)`,
      )
      .get(...values) as { id: number } | null;
    if (held !== null) return held.id;
    const add = this.log.db.query(`INSERT INTO usage_groups (${column}, host, model, provider, billing, tier, region, prompt_over, prompt_up_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return Number(add.run(...values).lastInsertRowid);
  }
}
