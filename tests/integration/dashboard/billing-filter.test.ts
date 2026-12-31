// The billings the lists' reads give each row, in a fixed number of queries, and Insights' numbers under the Billing filter.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { parseFilters, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const NOW = new Date().toISOString();

let record: TestRecord;
let db: Database;
let queries: RecordQueries;

function work(number: number, billings: ReadonlyArray<[billing: string | null, provider: string | null]>): void {
  const { store } = record;
  const task = store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: `Issue ${number}` }), title: `Task ${number}`, state: "in_progress" });
  for (const [billing, provider] of billings) {
    const run = store.appendRun(PLANNER, { role: "worker", taskId: task, startedAt: NOW });
    store.endRun(PLANNER, run, { endedAt: NOW, outcome: "finished", model: "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
    db.query("UPDATE runs SET billing = ?, provider = ? WHERE id = ?").run(billing, provider, run);
  }
  store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://github.com/o/r/pull/${number}`, repo_id: store.registerRepo(PLANNER, "."), state: "open", remote: "github.com/o/r", remote_id: `P${number}`, task_id: task, link_source: "tmb" });
}

beforeAll(() => {
  record = openRecord();
  db = new Database(record.path);
  queries = new RecordQueries(db);
  work(1, [["subscription", "anthropic"], [null, "openrouter"], ["api", "anthropic"], ["subscription", "customEndpoint"]]);
  work(2, [["subscription", "local"]]);
  work(3, []);
  for (const [name, billing] of [["one", "subscription"], ["two", "api"]] as const) {
    const id = record.store.openSession({ host: "claude-code", hostSessionId: name, role: "planner" });
    record.store.endSession("claude-code", name, [{ model: "opus", inputTokens: 1, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    db.query("UPDATE sessions SET billing = ?, provider = 'anthropic' WHERE id = ?").run(billing, id);
  }
});
afterAll(() => {
  db.close();
  record.close();
});

const LISTS = { issues: () => queries.issues(), tasks: () => queries.tasks(), pullRequests: () => queries.pullRequests() };

test.each(Object.entries(LISTS))("%s gives each row the billings of its work, its APIs once, none for work with no agent run", (_list, read) => {
  expect(read().map((row) => (row as { billings: string[] }).billings)).toEqual([["API", "Subscription"], ["Local"], []]);
});

test("Insights counts the runs and the conversations billed so, every API under one, and its menu offers each billing with how many hold it", () => {
  const scope = (query: string) => {
    const params = new URLSearchParams(query);
    return { period: { from: null, to: queries.insights.today(0) }, filters: parseFilters((name) => params.getAll(name)), tzOffset: 0 };
  };
  const counted = (query: string) => {
    const { runs, conversations } = queries.insights.insightTokens(scope(query));
    return [runs, conversations];
  };
  expect(["", "billing=Subscription", "billing=API", "billing=Local", "billing=Local&billing=Subscription"].map(counted)).toEqual([[5, 2], [1, 1], [3, 1], [1, 0], [2, 1]]);
  const { billing, model_id } = queries.insights.insightFilterOptions(scope("billing=Local"));
  expect(billing.toSorted((a, b) => a.value!.localeCompare(b.value!))).toEqual([
    { value: "API", runs: 3, conversations: 1 },
    { value: "Local", runs: 1, conversations: 0 },
    { value: "Subscription", runs: 1, conversations: 1 },
  ]);
  expect(model_id).toEqual([{ value: "opus", runs: 1, conversations: 0 }]);
});

test("each list reads the billings in one query, however many rows it has", () => {
  const billingReads = () =>
    Object.values(LISTS).map((read) => {
      const spy = spyOn(db, "query");
      try {
        read();
        return spy.mock.calls.filter(([sql]) => /SELECT DISTINCT .*r\.billing/.test(String(sql))).length;
      } finally {
        spy.mockRestore();
      }
    });
  expect(billingReads()).toEqual([1, 1, 1]);
  for (const number of [4, 5, 6]) work(number, [["api", "openai"]]);
  expect(billingReads()).toEqual([1, 1, 1]);
});
