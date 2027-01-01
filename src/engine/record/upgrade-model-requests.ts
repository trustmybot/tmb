// Schema version 81 (trustmybot/tmb#1436): one row per request a model answered, so that a usage can be traced to its requests and none
// is counted twice.
// - `model_requests`: one row per request, under its source and its id there. The key is the table itself (WITHOUT ROWID), which takes
//   less space than a rowid table with a unique index beside it. `request_id` has no text type of its own, as model-requests.ts keeps an
//   id of a known form packed in bytes.
//   `total` marks a row that is no single request: `split` and `unsplit` are of a usage with no requests, as each here is, and
//   `unnamed` is a reading's.
// - `usage_groups`: what many requests share, each combination once: a NULL is a value like any other there, so the unique indexes read
//   it as an empty text or -1. `agent_id` names the host's agent that made them, when it was started inside the run and is not its own.
//   There is one index per kind of owner, which also finds an owner's groups when a rebuild empties `runs`
//   and `sessions`.
// - `request_sources`: where an id is unique, a host or one transcript of it, so that a request names both in one small number.
// - `runs.missing_requests`: how many agents' requests a run's reading may miss, per cause. It is folded from the run's events.
// None of the tables is folded from events, as `prices` is not: a request never changes once it is answered, and an event for each would take about ten
// times its row. So a rebuild leaves them alone, and their links to `runs` and `sessions` are checked when their transaction ends.
// The usage held so far, the `cost` of the runs and of the sessions with tmb work, is carried over as rows that say they are totals: one
// for each part a model's usage was split in, else one for the model. Then the four columns that held tokens and amounts go, as both are
// sums of the requests from here on; the events keep what they held, and the fold skips it. How much the sessions with no tmb work used
// is noted in `meta`.
// Columns nothing read go too: `runs.extension_id`, `created_by` and `updated_at` of `sessions`, and all of `runs.host_report` but the
// cost the vendor named. The events keep what they held of each.
// Nothing here reads today's projection or usage code, so a later change to either never changes this step. The one rule it shares is
// which sessions have tmb work (tmb-work.ts).
import type { Database } from "bun:sqlite";
import { HAS_TMB_WORK } from "./tmb-work.ts";

const SHARED = "host, model, coalesce(provider, ''), coalesce(billing, ''), coalesce(tier, ''), coalesce(region, ''), coalesce(prompt_over, -1), coalesce(prompt_up_to, -1), coalesce(agent_id, '')";

const MODEL_REQUESTS_SQL = `
CREATE TABLE request_sources (
  id         INTEGER PRIMARY KEY,
  host       TEXT NOT NULL,
  transcript TEXT
);
CREATE UNIQUE INDEX idx_request_sources_host ON request_sources(host, coalesce(transcript, ''));

CREATE TABLE usage_groups (
  id           INTEGER PRIMARY KEY,
  run_id       TEXT REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED,
  session_id   TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  host         TEXT NOT NULL,
  model        TEXT NOT NULL,
  provider     TEXT,
  billing      TEXT,
  tier         TEXT,
  region       TEXT,
  prompt_over  INTEGER,
  prompt_up_to INTEGER,
  agent_id     TEXT,
  CHECK ((run_id IS NULL) <> (session_id IS NULL))
);
CREATE UNIQUE INDEX idx_usage_groups_run ON usage_groups(run_id, ${SHARED}) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX idx_usage_groups_session ON usage_groups(session_id, ${SHARED}) WHERE session_id IS NOT NULL;

CREATE TABLE model_requests (
  source_id             INTEGER NOT NULL REFERENCES request_sources(id),
  request_id            BLOB NOT NULL,
  group_id              INTEGER NOT NULL REFERENCES usage_groups(id),
  first_at              INTEGER,
  last_at               INTEGER,
  input_tokens          INTEGER NOT NULL,
  output_tokens         INTEGER NOT NULL,
  cache_read_tokens     INTEGER NOT NULL,
  cache_write_tokens    INTEGER NOT NULL,
  cache_write_5m_tokens INTEGER,
  cache_write_1h_tokens INTEGER,
  total                 TEXT CHECK (total IN ('split', 'unsplit', 'unnamed')),
  PRIMARY KEY (source_id, request_id)
) WITHOUT ROWID;
CREATE INDEX idx_model_requests_group ON model_requests(group_id);
ALTER TABLE runs ADD COLUMN missing_requests TEXT CHECK (missing_requests IS NULL OR json_valid(missing_requests));
`;

/** The `meta` key of how many sessions with no tmb work had a cost, and its tokens, as `{sessions, tokens}`; no row when none had. */
export const USAGE_LEFT_OUT_KEY = "usage_left_out";

/** A session's cost that its claimed run holds too: the run's is the one carried. */
const ON_ITS_RUN = `EXISTS (
  SELECT 1 FROM runs JOIN events ON events.record_id = runs.id
  WHERE runs.session_id = sessions.id AND runs.role = sessions.role AND sessions.role <> 'planner' AND runs.cost IS NOT NULL AND events.type = 'updated'
    AND json_extract(events.data, '$.bound_at_start') = 1 AND json_extract(events.data, '$.host_agent_id') = sessions.host_session_id
)`;

const RUNS_SQL = `SELECT id, coalesce(host, CASE WHEN json_valid(created_by) THEN json_extract(created_by, '$.host') END, 'unknown') AS host,
  provider, billing, cost, ended_at, started_at, 1 AS has_work FROM runs WHERE cost IS NOT NULL ORDER BY id`;
const SESSIONS_SQL = `SELECT id, host, provider, billing, cost, ended_at, started_at, ${HAS_TMB_WORK} AS has_work FROM sessions WHERE cost IS NOT NULL AND NOT ${ON_ITS_RUN} ORDER BY id`;
/** What tmb writes itself, such as an amount priced again, is no activity of the run or the session. */
const LAST_ACTIVITY_SQL = `SELECT max(at) AS at FROM (
  SELECT at FROM events WHERE record_id = ?1 AND actor_kind <> 'tmb' UNION ALL SELECT at FROM events WHERE actor_session = ?1)`;

const ADD_GROUP_SQL = "INSERT INTO usage_groups (run_id, session_id, host, model, provider, billing, tier, region, prompt_over, prompt_up_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const ADD_TOTAL_SQL = `INSERT INTO model_requests (source_id, request_id, group_id, first_at, last_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
  cache_write_5m_tokens, cache_write_1h_tokens, total) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

type Owner = { id: string; host: string; provider: string | null; billing: string | null; cost: string; ended_at: string | null; started_at: string | null; has_work: number };
type Fields = Record<string, unknown>;
/** The input, output, cache read and cache write tokens. */
type Counts = [number, number, number, number];
type Part = { first: number | null; tier: string | null; region: string | null; promptOver: number | null; promptUpTo: number | null; counts: Counts; writes5m: number | null; writes1h: number | null };
/** One model's stored usage: its parts, or the usage whole when it is not split. */
type Usage = { model: string; counts: Counts; last: number | null; parts: Part[]; isSplit: boolean };

const COUNT_KEYS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
/** The same counts in the flat cost the plugin migration wrote. */
const FLAT_KEYS = ["tokens_in", "tokens_out", "cache_read_tokens", "cache_creation_tokens"] as const;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isTokens = (value: unknown): value is number => isCount(value) && value >= 0;
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isLimit = (value: unknown): value is number | null => value === null || isTokens(value);
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const sumOf = (counts: readonly number[]): number => counts.reduce((sum, count) => sum + count, 0);

function msOf(time: unknown): number | null {
  const ms = typeof time === "string" ? Date.parse(time) : Number.NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** A stored part; null when it is malformed. */
function partOf(value: unknown): Part | null {
  if (!isFields(value)) return null;
  const { tier, region, promptOver, promptUpTo, cacheWrites = {} } = value;
  const first = msOf(value.firstUsedAt);
  const counts = COUNT_KEYS.map((key) => value[key]);
  if (first === null || !isTextOrNull(tier) || !isTextOrNull(region) || !isLimit(promptOver) || !isLimit(promptUpTo) || !counts.every(isTokens)) return null;
  if (!isFields(cacheWrites)) return null;
  const lifetimes = Object.values(cacheWrites);
  if (!lifetimes.every(isTokens) || sumOf(lifetimes) > counts[3]!) return null;
  return { first, tier, region, promptOver, promptUpTo, counts: counts as Counts, writes5m: (cacheWrites["5m"] as number | undefined) ?? null, writes1h: (cacheWrites["1h"] as number | undefined) ?? null };
}

function usageOf(model: string, counts: Counts, entry: Fields): Usage {
  const last = msOf(entry.lastUsedAt);
  const parts = Array.isArray(entry.parts) ? entry.parts.map(partOf) : [];
  const isSplit = parts.length > 0 && parts.every((part) => part !== null) && counts.every((count, i) => sumOf(parts.map((part) => part!.counts[i]!)) === count);
  if (isSplit) return { model, counts, last, parts: parts as Part[], isSplit };
  const whole: Part = { first: msOf(entry.firstUsedAt), tier: null, region: null, promptOver: null, promptUpTo: null, counts, writes5m: null, writes1h: null };
  return { model, counts, last, parts: [whole], isSplit };
}

/** A stored cost: a list of one entry per model, or the plugin migration's one flat object; none for any other text. */
function usagesOf(text: string): Usage[] {
  let cost: unknown;
  try {
    cost = JSON.parse(text);
  } catch {
    return [];
  }
  if (Array.isArray(cost)) {
    const isValid = cost.every((entry) => isFields(entry) && typeof entry.model === "string" && COUNT_KEYS.every((key) => isCount(entry[key])));
    return isValid ? (cost as Fields[]).map((entry) => usageOf(entry.model as string, COUNT_KEYS.map((key) => entry[key]) as Counts, entry)) : [];
  }
  if (!isFields(cost) || !FLAT_KEYS.some((key) => isCount(cost[key]))) return [];
  const { model, parts } = cost;
  const counts = FLAT_KEYS.map((key) => (isCount(cost[key]) ? cost[key] : 0)) as Counts;
  return [usageOf(typeof model === "string" && model.trim() !== "" ? model : "unknown", counts, { parts })];
}

/** Writes each cost as totals. A total's id is its owner's, its place in the cost and its model, so it is the same whenever it is made. */
function carryTotals(db: Database): void {
  const sources = new Map<string, number>();
  const groups = new Map<string, number>();
  const idIn = (held: Map<string, number>, key: string, sql: string, values: (string | number | null)[]): number => {
    const id = held.get(key) ?? Number(db.query(sql).run(...values).lastInsertRowid);
    held.set(key, id);
    return id;
  };
  const addTotal = db.query(ADD_TOTAL_SQL);
  const lastActivity = db.query(LAST_ACTIVITY_SQL);
  const leftOut = { sessions: 0, tokens: 0 };
  const carry = (owner: Owner, [run, session]: [string | null, string | null]): void => {
    const usages = usagesOf(owner.cost);
    if (owner.has_work === 0) {
      leftOut.sessions += 1;
      leftOut.tokens += sumOf(usages.flatMap(({ counts }) => counts));
      return;
    }
    const isTimed = usages.every(({ last }) => last !== null);
    const lastKnown = isTimed ? null : (msOf(owner.ended_at) ?? msOf((lastActivity.get(owner.id) as { at: string | null }).at) ?? msOf(owner.started_at));
    let place = 0;
    for (const { model, last, parts, isSplit } of usages) {
      for (const { first, tier, region, promptOver, promptUpTo, counts, writes5m, writes1h } of parts) {
        const shared = [run, session, owner.host, model, owner.provider, owner.billing, tier, region, promptOver, promptUpTo];
        const group = idIn(groups, JSON.stringify(shared), ADD_GROUP_SQL, shared);
        const source = idIn(sources, owner.host, "INSERT INTO request_sources (host) VALUES (?)", [owner.host]);
        addTotal.run(source, `total:${owner.id}:${place}:${model}`, group, first, last ?? (lastKnown === null ? null : Math.max(lastKnown, first ?? lastKnown)), ...counts, writes5m, writes1h, isSplit ? "split" : "unsplit");
        place += 1;
      }
    }
  };
  for (const run of db.query(RUNS_SQL).all() as Owner[]) carry(run, [run.id, null]);
  for (const session of db.query(SESSIONS_SQL).all() as Owner[]) carry(session, [null, session.id]);
  if (leftOut.sessions > 0) db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(USAGE_LEFT_OUT_KEY, JSON.stringify(leftOut));
}

const DROP_COLUMNS_SQL = ["runs", "sessions"].flatMap((table) => ["cost", "amount"].map((column) => `ALTER TABLE ${table} DROP COLUMN ${column};`)).join("\n");

const DROP_UNREAD_SQL = `
DROP INDEX idx_runs_extension;
ALTER TABLE runs DROP COLUMN extension_id;
ALTER TABLE sessions DROP COLUMN created_by;
ALTER TABLE sessions DROP COLUMN updated_at;
UPDATE runs SET host_report = CASE WHEN json_extract(host_report, '$.vendorReportedCost') IS NOT NULL
  THEN json_object('vendorReportedCost', json_extract(host_report, '$.vendorReportedCost')) END WHERE host_report IS NOT NULL;
`;

/** Adds `request_sources`, `usage_groups`, `model_requests` and `runs.missing_requests`, with the usage held so far as totals, and drops the `cost` and `amount` of runs and sessions and what nothing read of them. */
export function upgradeModelRequests(db: Database): void {
  db.run(MODEL_REQUESTS_SQL);
  carryTotals(db);
  db.run(DROP_COLUMNS_SQL);
  db.run(DROP_UNREAD_SQL);
}
