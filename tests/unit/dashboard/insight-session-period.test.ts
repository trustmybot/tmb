// Every Insights figure of conversations counts only what they used in the period picked.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { giveAmount } from "../../lib/priced-usage.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const INSIDE = "2026-03-10T12:00:00.000Z";
const OUTSIDE = "2026-01-10T12:00:00.000Z";
const NO_FILTERS = { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] };
const scopeOf = (from: string, to: string) => ({ period: { from, to }, tzOffset: 0, filters: NO_FILTERS });
const MARCH = scopeOf("2026-03-01", "2026-03-31");

let record: TestRecord;
let db: Database;
let queries: RecordQueries;

beforeAll(() => {
  record = openRecord();
  const session = (id: string, at: string, output: number) =>
    record.store.backdated(at, () => {
      record.store.openSession({ host: "claude-code", hostSessionId: id, role: "planner" });
      record.store.endSession("claude-code", id, [{ model: "opus", inputTokens: 0, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    });
  session("inside", INSIDE, 100);
  session("outside", OUTSIDE, 7000);
  db = new Database(record.path);
  for (const [id, at] of [["inside", INSIDE], ["outside", OUTSIDE]] as const) db.query("UPDATE sessions SET started_at = ?, ended_at = ? WHERE host_session_id = ?").run(at, at, id);
  queries = new RecordQueries(db);
});

afterAll(() => {
  db.close();
  record.close();
});

const figures = (scope: ReturnType<typeof scopeOf>) => {
  const tokens = queries.insights.insightTokens(scope);
  return {
    conversations: tokens.conversations + tokens.conversationsNotMeasured,
    output: tokens.buckets.flatMap((bucket) => bucket.mainModels).reduce((sum, model) => sum + model.output, 0),
    offered: queries.insights.insightFilterOptions(scope).model_id.map(({ value, conversations }) => [value, conversations]),
  };
};

test("a session outside the period is in no session figure, and is in those of its own period", () => {
  expect(figures(MARCH)).toEqual({ conversations: 1, output: 100, offered: [["opus", 1]] });
  expect(figures(scopeOf("2026-01-01", "2026-01-31"))).toEqual({ conversations: 1, output: 7000, offered: [["opus", 1]] });
  expect(figures(scopeOf("2026-02-01", "2026-02-28"))).toEqual({ conversations: 0, output: 0, offered: [] });
});

test("the read of session usage answers only the sessions of the days it is given", () => {
  const read: string[] = [];
  const spied = new Proxy(db, {
    get: (target, key) =>
      key !== "query"
        ? Reflect.get(target, key)
        : (sql: string) => {
            const statement = target.query(sql);
            if (!sql.includes("FROM sessions s WHERE s.started_at")) return statement;
            return { all: (...params: string[]) => { const rows = statement.all(...params) as { started_at: string }[]; read.push(...rows.map((row) => row.started_at)); return rows; } };
          },
  });
  new RecordQueries(spied).insights.insightFilterOptions(MARCH);
  expect(read.length).toBeGreaterThan(0);
  expect(new Set(read)).toEqual(new Set([INSIDE]));
});

test("a conversation's amount is an estimate until the record says it was billed by the token", () => {
  const write = new Database(record.path);
  const { id } = write.query("SELECT id FROM sessions WHERE host_session_id = 'inside'").get() as { id: string };
  const bill = (billing: string | null) => write.query("UPDATE sessions SET billing = ? WHERE id = ?").run(billing, id);
  const estimated = () => {
    const { pricedConversations, estimatedConversations } = queries.insights.insightTokens(MARCH).amount;
    return { pricedConversations, estimatedConversations };
  };
  try {
    giveAmount(write, { of: "session", id }, { lines: [{ model: "opus", day: INSIDE.slice(0, 10), currency: "USD", low: 2, high: 2, prices: [] }], missing: [] });
    expect(estimated()).toEqual({ pricedConversations: 1, estimatedConversations: 1 });
    bill("api");
    expect(estimated()).toEqual({ pricedConversations: 1, estimatedConversations: 0 });
  } finally {
    bill(null);
    write.close();
  }
});
