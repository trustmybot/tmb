// What runs used is read once for all the reads of an unchanged record, and again once any connection changed it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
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
