// What runs used is read once for all the reads of an unchanged record, and again once any connection changed it, in a
// number of queries that does not grow with the sessions.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { NO_RUN_FILTERS } from "../../../src/dashboard/record/run-filters.ts";
import type { Actor, ModelUsage } from "../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const usage = (outputTokens: number): ModelUsage[] => [{ model: "a", inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }];

let record: TestRecord;
let db: Database;
let queries: RecordQueries;
beforeEach(() => {
  record = openRecord();
  db = new Database(record.path);
  queries = new RecordQueries(db);
});
afterEach(() => {
  db.close();
  record.close();
});

/** The output tokens of each run, newest first, and how often the requests were summed for them. */
function read(of: () => unknown[] = () => queries.runs(10).map((run) => (run.tokens as { output: number } | null)?.output ?? null)) {
  const asked = spyOn(db, "query");
  const output = of();
  const sums = asked.mock.calls.filter(([sql]) => String(sql).includes("FROM asked")).length;
  asked.mockRestore();
  return { output, sums };
}

test("a second read of an unchanged record takes the usage held, and a change by either connection has it read again", () => {
  const run = record.store.appendRun(WORKER, { role: "worker" });
  record.store.endRun(WORKER, run, { outcome: "finished", cost: usage(5) });
  expect(read()).toEqual({ output: [5], sums: 1 });
  expect(read()).toEqual({ output: [5], sums: 0 });
  record.store.setRunCost(WORKER, run, usage(8));
  expect(read()).toEqual({ output: [8], sums: 1 });
  db.run("UPDATE model_requests SET output_tokens = 9");
  expect(read()).toEqual({ output: [9], sums: 1 });
});

test("a run held with its tokens alone gets its amount when a read asks for it", () => {
  const run = record.store.appendRun(WORKER, { role: "worker" });
  record.store.endRun(WORKER, run, { outcome: "finished", cost: usage(5) });
  expect(queries.dayMeasures(0, 10)).toMatchObject([{ runs: 1, unmeasured: 0 }]);
  expect(queries.runs(10)).toMatchObject([{ tokens: { output: 5 }, amount: { gaps: [expect.anything()] } }]);
});

test("All-time Insights and Conversations ask as many queries of a record with many sessions as of one with few", () => {
  const scope = { period: { from: null, to: "2100-01-01" }, tzOffset: 0, filters: NO_FILTERS, repo: undefined };
  const reads: Record<string, (from: RecordQueries) => unknown> = {
    tokens: (from) => from.insights.insightTokens(scope),
    cost: (from) => from.insights.insightCost(scope),
    filters: (from) => from.insights.insightFilterOptions(scope),
    conversations: (from) => from.conversationMeasures(200, undefined, NO_RUN_FILTERS),
  };
  /** How many queries each read runs for a reader that holds nothing yet; one prepared once and run again counts each time. */
  const asked = () =>
    Object.fromEntries(
      Object.entries(reads).map(([name, read]) => {
        const fresh = new Database(record.path);
        let ran = 0;
        const prepare = fresh.query.bind(fresh);
        const counted = spyOn(fresh, "query").mockImplementation(((sql: string) =>
          new Proxy(prepare(sql), {
            get: (statement, key) => {
              const held = Reflect.get(statement, key, statement) as unknown;
              if (typeof held !== "function") return held;
              return (...params: unknown[]) => {
                if (key === "all" || key === "get" || key === "values" || key === "iterate") ran += 1;
                return held.apply(statement, params) as unknown;
              };
            },
          })) as typeof fresh.query);
        read(new RecordQueries(fresh));
        counted.mockRestore();
        fresh.close();
        return [name, ran];
      }),
    );
  /** Sessions of planners on a model each, with a run of another model in each, all with tokens, and every second one a namesake of the one before. */
  const fill = (from: number, to: number) => {
    for (let n = from; n < to; n += 1) {
      const session = { host: "claude-code", hostSessionId: `s${n}`, role: "planner" };
      record.store.openSession(session);
      const planner = record.store.sessionOf("claude-code", `s${n}`)!;
      const actor: Actor = { kind: "agent", role: "planner", host: "claude-code", session: planner.id };
      record.store.createIssue(actor, { title: `Goal ${n}` });
      const run = record.store.appendRun(actor, { role: "worker" });
      record.store.endRun(actor, run, { outcome: "finished", cost: [{ ...usage(n + 1)[0]!, model: `run-model-${n}` }] });
      record.store.setRunProvider(actor, run, "anthropic");
      record.store.endSession("claude-code", `s${n}`, [{ ...usage(n + 1)[0]!, model: `own-model-${n}` }]);
      db.run("UPDATE conversations SET host_name = ? WHERE id = ?", [`Billing ${n >> 1}`, planner.conversationId]);
    }
  };
  fill(0, 4);
  const few = asked();
  for (const ran of Object.values(few)) expect(ran).toBeGreaterThan(0);
  expect(queries.conversationMeasures(200, undefined, NO_RUN_FILTERS)).toHaveLength(4);
  fill(4, 40);
  expect(queries.conversationMeasures(200, undefined, NO_RUN_FILTERS)).toHaveLength(40);
  expect(asked()).toEqual(few);
});
